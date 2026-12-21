import { Router } from "express";
import { z } from "zod";
import { supabaseAdmin } from "../../config/supabase";
import { AuthRequest, requirePermission } from "../../middleware/auth";
import { audit } from "../../services/audit";
import { LOCALES } from "../../services/content.service";
import { BOOK_NAME, lookupBook } from "../../services/bible.books";
import {
  aliasesFrom,
  loadVersion,
  lookupPassage,
  licenceProblem,
} from "../../services/bible.service";

const router = Router();
router.param("code", (_req, res, next, value) =>
  /^[A-Z0-9_-]{2,20}$/.test(value)
    ? next()
    : res
        .status(400)
        .json({
          message: "Version codes are 2 to 20 capital letters, numbers, _ or -",
        })
);

const bookNames = z
  .record(z.string(), z.string().min(1).max(60))
  .refine((o) => Object.keys(o).every((k) => BOOK_NAME.has(k)), {
    message: "book_names keys must be OSIS book ids such as Gen or 1John",
  });

const fields = z.object({
  name: z.string().min(1).max(120),
  locale: z.enum(LOCALES),
  license_kind: z.enum(["public_domain", "licensed"]),
  license_holder: z.string().max(200).nullable(),
  license_reference: z.string().max(200).nullable(),
  license_expires_on: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .nullable(),
  terms_url: z.string().url().nullable(),
  attribution: z.string().max(1000).nullable(),
  max_verses_per_passage: z.number().int().min(1).max(500).nullable(),
  book_names: bookNames,
  is_default: z.boolean(),
  active: z.boolean(),
});

const createSchema = fields
  .partial()
  .omit({ active: true, is_default: true })
  .extend({
    code: z.string().regex(/^[A-Z0-9_-]{2,20}$/),
    name: fields.shape.name,
    locale: fields.shape.locale,
    license_kind: fields.shape.license_kind,
  });

const dbMessage = (e: { code?: string; message: string }) =>
  e.code === "23514"
    ? "A licensed version needs license_holder and license_reference"
    : e.message;

const countVerses = async (code: string) => {
  const { count } = await supabaseAdmin
    .from("bible_verses")
    .select("*", { count: "exact", head: true })
    .eq("version_code", code);
  return count ?? 0;
};

/* ---------- versions ---------- */

router.get("/versions", async (_req, res) => {
  const { data, error } = await supabaseAdmin
    .from("bible_versions")
    .select("*")
    .order("locale")
    .order("code");
  if (error) throw error;
  const rows = await Promise.all(
    (data ?? []).map(async (v: any) => ({
      ...v,
      verse_count: await countVerses(v.code),
    }))
  );
  res.json(rows);
});

// a new version starts inactive: import the verses first, then activate it
router.post(
  "/versions",
  requirePermission("scripture:manage"),
  async (req: AuthRequest, res) => {
    const body = createSchema.safeParse(req.body);
    if (!body.success) return res.status(400).json(body.error.flatten());

    const { data, error } = await supabaseAdmin
      .from("bible_versions")
      .insert({ ...body.data, active: false, is_default: false })
      .select()
      .single();
    if (error) {
      if (error.code === "23505")
        return res
          .status(409)
          .json({ message: "That version code already exists" });
      return res.status(400).json({ message: dbMessage(error) });
    }
    await audit(req, {
      action: "scripture.version.create",
      entityType: "bible_version",
      entityId: data.code,
      summary: `Created Bible version ${data.code} (${data.license_kind})`,
      after: { ...data, book_names: undefined },
    });
    res.status(201).json(data);
  }
);

router.patch(
  "/versions/:code",
  requirePermission("scripture:manage"),
  async (req: AuthRequest, res) => {
    const body = fields.partial().safeParse(req.body);
    if (!body.success) return res.status(400).json(body.error.flatten());

    const before = await loadVersion(req.params.code);
    if (!before) return res.status(404).json({ message: "Version not found" });

    const next = { ...before, ...body.data };
    if (body.data.active === true || body.data.is_default === true) {
      if ((await countVerses(before.code)) === 0)
        return res
          .status(409)
          .json({
            message: "Import the verses before activating this version",
          });
      const problem = licenceProblem({ ...next, active: true });
      if (problem) return res.status(409).json({ message: problem });
    }
    if (body.data.is_default === true && !next.active)
      return res
        .status(409)
        .json({ message: "Only an active version can be the default" });

    if (body.data.is_default === true)
      await supabaseAdmin
        .from("bible_versions")
        .update({ is_default: false })
        .eq("locale", next.locale)
        .neq("code", before.code);

    const { data, error } = await supabaseAdmin
      .from("bible_versions")
      .update(body.data)
      .eq("code", before.code)
      .select()
      .single();
    if (error) return res.status(400).json({ message: dbMessage(error) });

    await audit(req, {
      action: "scripture.version.update",
      entityType: "bible_version",
      entityId: before.code,
      summary: `Updated Bible version ${before.code}`,
      before: { ...before, book_names: undefined },
      after: { ...data, book_names: undefined },
    });
    res.json(data);
  }
);

/* ---------- verses (licensed text) ---------- */

const verseRow = z.object({
  book: z.string().min(1).max(40),
  chapter: z.number().int().min(1).max(200),
  verse: z.number().int().min(1).max(200),
  text: z.string().trim().min(1).max(3000),
});

// import in batches of up to 2000 verses; the same verse sent again is overwritten
router.post(
  "/versions/:code/verses",
  requirePermission("scripture:manage"),
  async (req: AuthRequest, res) => {
    const body = z
      .object({ verses: z.array(verseRow).min(1).max(2000) })
      .safeParse(req.body);
    if (!body.success) return res.status(400).json(body.error.flatten());

    const version = await loadVersion(req.params.code);
    if (!version) return res.status(404).json({ message: "Version not found" });

    const extra = aliasesFrom(version.book_names);
    const unknown = new Set<string>();
    const rows = new Map<string, any>();
    for (const v of body.data.verses) {
      const book = lookupBook(v.book, extra);
      if (!book) {
        unknown.add(v.book);
        continue;
      }
      rows.set(`${book}|${v.chapter}|${v.verse}`, {
        version_code: version.code,
        book,
        chapter: v.chapter,
        verse: v.verse,
        text: v.text,
      });
    }
    if (unknown.size)
      return res
        .status(400)
        .json({
          message: "Some book names are not recognised",
          books: [...unknown].slice(0, 20),
        });

    const list = [...rows.values()];
    for (let i = 0; i < list.length; i += 1000) {
      const { error } = await supabaseAdmin
        .from("bible_verses")
        .upsert(list.slice(i, i + 1000), {
          onConflict: "version_code,book,chapter,verse",
        });
      if (error) return res.status(400).json({ message: error.message });
    }

    // summary only: the licensed text itself is never copied into the audit log
    await audit(req, {
      action: "scripture.verses.import",
      entityType: "bible_version",
      entityId: version.code,
      summary: `Imported ${list.length} verses into ${version.code}`,
      after: { verses: list.length },
    });
    res
      .status(201)
      .json({ imported: list.length, total: await countVerses(version.code) });
  }
);

router.delete(
  "/versions/:code/verses",
  requirePermission("scripture:manage"),
  async (req: AuthRequest, res) => {
    const body = z.object({ confirm: z.string() }).safeParse(req.body);
    if (!body.success || body.data.confirm !== req.params.code)
      return res
        .status(400)
        .json({
          message: `Send { "confirm": "${req.params.code}" } to delete all verses`,
        });

    const before = await countVerses(req.params.code);
    const { error } = await supabaseAdmin
      .from("bible_verses")
      .delete()
      .eq("version_code", req.params.code);
    if (error) return res.status(400).json({ message: error.message });
    await supabaseAdmin
      .from("bible_versions")
      .update({ active: false, is_default: false })
      .eq("code", req.params.code);

    await audit(req, {
      action: "scripture.verses.clear",
      entityType: "bible_version",
      entityId: req.params.code,
      summary: `Deleted all verses of ${req.params.code} and deactivated it`,
      before: { verses: before },
    });
    res.status(204).send();
  }
);

// spot-check the stored text (administrators only)
router.get(
  "/versions/:code/verses",
  requirePermission("scripture:manage"),
  async (req, res) => {
    const q = z
      .object({
        book: z.string().min(1),
        chapter: z.coerce.number().int().min(1).optional(),
      })
      .safeParse(req.query);
    if (!q.success) return res.status(400).json(q.error.flatten());

    const version = await loadVersion(req.params.code);
    if (!version) return res.status(404).json({ message: "Version not found" });
    const book = lookupBook(q.data.book, aliasesFrom(version.book_names));
    if (!book) return res.status(400).json({ message: "Unknown book" });

    let query = supabaseAdmin
      .from("bible_verses")
      .select("chapter,verse,text")
      .eq("version_code", version.code)
      .eq("book", book)
      .order("chapter")
      .order("verse")
      .limit(1000);
    if (q.data.chapter) query = query.eq("chapter", q.data.chapter);
    const { data, error } = await query;
    if (error) throw error;
    res.json({ version: version.code, book, verses: data ?? [] });
  }
);

/* ---------- look up a passage (what the editor uses) ---------- */

router.post("/resolve", async (req, res) => {
  const body = z
    .object({
      reference: z.string().min(1).max(200),
      version: z.string().max(20).optional(),
      locale: z.enum(LOCALES).default("en"),
    })
    .safeParse(req.body);
  if (!body.success) return res.status(400).json(body.error.flatten());

  const found = await lookupPassage(body.data.reference, {
    version: body.data.version ?? null,
    locale: body.data.locale,
  });
  if (!found.ok) return res.status(422).json({ message: found.error });
  res.json(found);
});

export default router;
