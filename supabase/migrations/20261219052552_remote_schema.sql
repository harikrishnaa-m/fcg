SET local check_function_bodies = off;

ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" REVOKE ALL ON SEQUENCES FROM "anon";

ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" REVOKE ALL ON SEQUENCES FROM "authenticated";

ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" REVOKE ALL ON SEQUENCES FROM "service_role";

ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" REVOKE ALL ON FUNCTIONS FROM "anon";

ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" REVOKE ALL ON FUNCTIONS FROM "authenticated";

ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" REVOKE ALL ON FUNCTIONS FROM "service_role";

ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" REVOKE ALL ON TABLES FROM "anon";

ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" REVOKE ALL ON TABLES FROM "authenticated";

CREATE TABLE "public"."audit_log" (
  "id"          bigint                   GENERATED ALWAYS AS IDENTITY NOT NULL,
  "at"          timestamp with time zone NOT NULL DEFAULT now(),
  "actor_id"    uuid,
  "actor_email" text,
  CONSTRAINT "audit_log_pkey" PRIMARY KEY (id)
);

ALTER TABLE "public"."audit_log"
  ENABLE ROW LEVEL SECURITY;

CREATE TABLE "public"."card_relations" (
  "card_id"         uuid NOT NULL,
  "related_card_id" uuid NOT NULL,
  CONSTRAINT "card_relations_check" CHECK ((card_id <> related_card_id)),
  CONSTRAINT "card_relations_pkey" PRIMARY KEY (card_id, related_card_id)
);

ALTER TABLE "public"."card_relations"
  ENABLE ROW LEVEL SECURITY;

CREATE TABLE "public"."card_reviews" (
  "id"             uuid                     NOT NULL DEFAULT gen_random_uuid(),
  "translation_id" uuid                     NOT NULL,
  "stage"          text                     NOT NULL,
  "action"         text                     NOT NULL,
  "note"           text,
  "actor_id"       uuid,
  "created_at"     timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT "card_reviews_action_check" CHECK ((action = ANY (ARRAY['advance'::text, 'reject'::text, 'reset'::text, 'publish'::text, 'unpublish'::text]))),
  CONSTRAINT "card_reviews_pkey" PRIMARY KEY (id)
);

ALTER TABLE "public"."card_reviews"
  ENABLE ROW LEVEL SECURITY;

CREATE TABLE "public"."card_translations" (
  "id"        uuid   NOT NULL DEFAULT gen_random_uuid(),
  "card_id"   uuid   NOT NULL,
  "locale"    text   NOT NULL,
  "title"     text   NOT NULL,
  "subtitle"  text,
  "overview"  text[] NOT NULL DEFAULT '{}'::text[],
  "on_screen" text,
  "facts"     jsonb  NOT NULL DEFAULT '[]'::jsonb,
  "questions" text[] NOT NULL DEFAULT '{}'::text[],
  "sources"   jsonb  NOT NULL DEFAULT '[]'::jsonb,
  CONSTRAINT "card_translations_card_id_locale_key" UNIQUE (card_id, LOCALE),
  CONSTRAINT "card_translations_locale_check" CHECK ((locale ~ '^[a-z]{2,3}(-[A-Za-z0-9]+)?$'::text)),
  CONSTRAINT "card_translations_pkey" PRIMARY KEY (id)
);

ALTER TABLE "public"."card_translations"
  ENABLE ROW LEVEL SECURITY;

CREATE TABLE "public"."cards" (
  "id"                 uuid                     NOT NULL DEFAULT gen_random_uuid(),
  "video_id"           uuid                     NOT NULL,
  "kind"               text                     NOT NULL,
  "appears_at_seconds" integer                  NOT NULL DEFAULT 0,
  "picture_url"        text,
  "picture_label"      text,
  "picture_zoom"       text                     NOT NULL DEFAULT 'cover'::text,
  "focus_x"            smallint                 NOT NULL DEFAULT 50,
  "focus_y"            smallint                 NOT NULL DEFAULT 50,
  "linked_article_id"  uuid,
  "linked_extra_id"    uuid,
  "created_at"         timestamp with time zone NOT NULL DEFAULT now(),
  "updated_at"         timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT "cards_appears_at_seconds_check" CHECK ((appears_at_seconds >= 0)),
  CONSTRAINT "cards_focus_x_check" CHECK (((focus_x >= 0) AND (focus_x <= 100))),
  CONSTRAINT "cards_focus_y_check" CHECK (((focus_y >= 0) AND (focus_y <= 100))),
  CONSTRAINT "cards_pkey" PRIMARY KEY (id)
);

ALTER TABLE "public"."cards"
  ENABLE ROW LEVEL SECURITY;

CREATE TABLE "public"."categories" (
  "id"         uuid                     NOT NULL DEFAULT gen_random_uuid(),
  "name"       text                     NOT NULL,
  "slug"       text                     NOT NULL,
  "created_at" timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT "categories_name_key" UNIQUE (name),
  CONSTRAINT "categories_pkey" PRIMARY KEY (id),
  CONSTRAINT "categories_slug_key" UNIQUE (slug)
);

ALTER TABLE "public"."categories"
  ENABLE ROW LEVEL SECURITY;

CREATE TABLE "public"."episodes" (
  "id"               uuid    NOT NULL DEFAULT gen_random_uuid(),
  "season_id"        uuid    NOT NULL,
  "episode_number"   integer NOT NULL,
  "title"            text    NOT NULL,
  "description"      text,
  "thumbnail_url"    text,
  "video_url"        text,
  "duration_seconds" integer,
  CONSTRAINT "episodes_pkey" PRIMARY KEY (id),
  CONSTRAINT "episodes_season_id_episode_number_key" UNIQUE (season_id, episode_number)
);

ALTER TABLE "public"."episodes"
  ENABLE ROW LEVEL SECURITY;

CREATE TABLE "public"."media_assets" (
  "id"              uuid NOT NULL DEFAULT gen_random_uuid(),
  "provider"        text NOT NULL DEFAULT 'mux'::text,
  "mux_upload_id"   text,
  "mux_asset_id"    text,
  "mux_playback_id" text,
  CONSTRAINT "media_assets_mux_asset_id_key" UNIQUE (mux_asset_id),
  CONSTRAINT "media_assets_mux_upload_id_key" UNIQUE (mux_upload_id),
  CONSTRAINT "media_assets_pkey" PRIMARY KEY (id)
);

ALTER TABLE "public"."media_assets"
  ENABLE ROW LEVEL SECURITY;

CREATE TABLE "public"."profiles" (
  "id"        uuid NOT NULL,
  "email"     text,
  "full_name" text,
  CONSTRAINT "profiles_pkey" PRIMARY KEY (id)
);

ALTER TABLE "public"."profiles"
  ENABLE ROW LEVEL SECURITY;

CREATE TABLE "public"."seasons" (
  "id"            uuid                     NOT NULL DEFAULT gen_random_uuid(),
  "series_id"     uuid                     NOT NULL,
  "season_number" integer                  NOT NULL,
  "title"         text,
  "created_at"    timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT "seasons_pkey" PRIMARY KEY (id),
  CONSTRAINT "seasons_series_id_season_number_key" UNIQUE (series_id, season_number)
);

ALTER TABLE "public"."seasons"
  ENABLE ROW LEVEL SECURITY;

CREATE TABLE "public"."series_categories" (
  "series_id"   uuid NOT NULL,
  "category_id" uuid NOT NULL,
  CONSTRAINT "series_categories_pkey" PRIMARY KEY (series_id, category_id)
);

ALTER TABLE "public"."series_categories"
  ENABLE ROW LEVEL SECURITY;

CREATE TABLE "public"."series" (
  "id"              uuid    NOT NULL DEFAULT gen_random_uuid(),
  "title"           text    NOT NULL,
  "slug"            text    NOT NULL,
  "description"     text,
  "poster_url"      text,
  "banner_url"      text,
  "release_year"    integer,
  "maturity_rating" text,
  CONSTRAINT "series_pkey" PRIMARY KEY (id),
  CONSTRAINT "series_slug_key" UNIQUE (slug)
);

ALTER TABLE "public"."series"
  ENABLE ROW LEVEL SECURITY;

CREATE TABLE "public"."video_categories" (
  "video_id"    uuid NOT NULL,
  "category_id" uuid NOT NULL,
  CONSTRAINT "video_categories_pkey" PRIMARY KEY (video_id, category_id)
);

ALTER TABLE "public"."video_categories"
  ENABLE ROW LEVEL SECURITY;

CREATE TABLE "public"."videos" (
  "id"               uuid    NOT NULL DEFAULT gen_random_uuid(),
  "title"            text    NOT NULL,
  "slug"             text    NOT NULL,
  "description"      text,
  "thumbnail_url"    text,
  "video_url"        text,
  "duration_seconds" integer,
  "release_year"     integer,
  "maturity_rating"  text,
  CONSTRAINT "videos_pkey" PRIMARY KEY (id),
  CONSTRAINT "videos_slug_key" UNIQUE (slug)
);

ALTER TABLE "public"."videos"
  ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON SEQUENCE "public"."audit_log_id_seq" FROM "anon";

REVOKE ALL ON SEQUENCE "public"."audit_log_id_seq" FROM "authenticated";

CREATE TYPE "public"."app_role" AS ENUM (
  'super_admin',
  'admin',
  'tech',
  'approver',
  'reviewer',
  'writer',
  'translator',
  'analyst'
);

ALTER TABLE "public"."audit_log"
  ADD COLUMN "actor_roles" public.app_role[];

ALTER TABLE "public"."audit_log"
  ADD COLUMN "action" text NOT NULL;

ALTER TABLE "public"."audit_log"
  ADD COLUMN "entity_type" text NOT NULL;

ALTER TABLE "public"."audit_log"
  ADD COLUMN "entity_id" text;

ALTER TABLE "public"."audit_log"
  ADD COLUMN "film_id" uuid;

ALTER TABLE "public"."audit_log"
  ADD COLUMN "summary" text;

ALTER TABLE "public"."audit_log"
  ADD COLUMN "before" jsonb;

ALTER TABLE "public"."audit_log"
  ADD COLUMN "after" jsonb;

ALTER TABLE "public"."audit_log"
  ADD COLUMN "ip" text;

CREATE TYPE "public"."card_status" AS ENUM (
  'draft',
  'fact_check',
  'theology',
  'final_signoff',
  'ready'
);

ALTER TABLE "public"."card_translations"
  ADD COLUMN "status" public.card_status NOT NULL DEFAULT 'draft'::public.card_status;

ALTER TABLE "public"."card_translations"
  ADD COLUMN "published" jsonb;

ALTER TABLE "public"."card_translations"
  ADD COLUMN "published_at" timestamp WITH time zone;

ALTER TABLE "public"."card_translations"
  ADD COLUMN "created_at" timestamp WITH time zone NOT NULL DEFAULT now();

ALTER TABLE "public"."card_translations"
  ADD COLUMN "updated_at" timestamp WITH time zone NOT NULL DEFAULT now();

CREATE TYPE "public"."content_status" AS ENUM (
  'draft',
  'published'
);

ALTER TABLE "public"."episodes"
  ADD COLUMN "status" public.content_status NOT NULL DEFAULT 'draft'::public.content_status;

ALTER TABLE "public"."episodes"
  ADD COLUMN "created_at" timestamp WITH time zone NOT NULL DEFAULT now();

ALTER TABLE "public"."episodes"
  ADD COLUMN "updated_at" timestamp WITH time zone NOT NULL DEFAULT now();

ALTER TABLE "public"."episodes"
  ADD COLUMN "video_path" text;

ALTER TABLE "public"."episodes"
  ADD COLUMN "media_asset_id" uuid;

ALTER TABLE "public"."series"
  ADD COLUMN "status" public.content_status NOT NULL DEFAULT 'draft'::public.content_status;

ALTER TABLE "public"."series"
  ADD COLUMN "created_at" timestamp WITH time zone NOT NULL DEFAULT now();

ALTER TABLE "public"."series"
  ADD COLUMN "updated_at" timestamp WITH time zone NOT NULL DEFAULT now();

ALTER TABLE "public"."videos"
  ADD COLUMN "status" public.content_status NOT NULL DEFAULT 'draft'::public.content_status;

ALTER TABLE "public"."videos"
  ADD COLUMN "created_at" timestamp WITH time zone NOT NULL DEFAULT now();

ALTER TABLE "public"."videos"
  ADD COLUMN "updated_at" timestamp WITH time zone NOT NULL DEFAULT now();

ALTER TABLE "public"."videos"
  ADD COLUMN "video_path" text;

ALTER TABLE "public"."videos"
  ADD COLUMN "media_asset_id" uuid;

CREATE TYPE "public"."media_status" AS ENUM (
  'uploading',
  'processing',
  'ready',
  'errored'
);

ALTER TABLE "public"."media_assets"
  ADD COLUMN "status" public.media_status NOT NULL DEFAULT 'uploading'::public.media_status;

ALTER TABLE "public"."media_assets"
  ADD COLUMN "duration_seconds" numeric;

ALTER TABLE "public"."media_assets"
  ADD COLUMN "error_message" text;

ALTER TABLE "public"."media_assets"
  ADD COLUMN "created_at" timestamp WITH time zone NOT NULL DEFAULT now();

ALTER TABLE "public"."media_assets"
  ADD COLUMN "updated_at" timestamp WITH time zone NOT NULL DEFAULT now();

CREATE TYPE "public"."user_role" AS ENUM (
  'user',
  'admin'
);

ALTER TABLE "public"."profiles"
  ADD COLUMN "role" public.user_role NOT NULL DEFAULT 'user'::public.user_role;

ALTER TABLE "public"."profiles"
  ADD COLUMN "created_at" timestamp WITH time zone DEFAULT now();

ALTER TABLE "public"."profiles"
  ADD COLUMN "roles" public.app_role[] NOT NULL DEFAULT '{}'::public.app_role[];

CREATE OR REPLACE FUNCTION public.audit_log_immutable()
  RETURNS TRIGGER
  LANGUAGE plpgsql
  SET search_path TO ''
  AS $function$
begin raise exception 'audit_log is append-only'; end; $function$;

REVOKE ALL ON FUNCTION "public"."audit_log_immutable"() FROM "anon", "authenticated", "service_role";

CREATE OR REPLACE FUNCTION public.handle_new_user()
  RETURNS TRIGGER
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
begin
  insert into public.profiles (id, email, full_name)
  values (new.id, new.email, new.raw_user_meta_data->>'full_name');
  return new;
end;
$function$;

REVOKE ALL ON FUNCTION "public"."handle_new_user"() FROM "anon", "authenticated", "service_role";

CREATE OR REPLACE FUNCTION public.set_updated_at()
  RETURNS TRIGGER
  LANGUAGE plpgsql
  SET search_path TO ''
  AS $function$
begin new.updated_at = now(); return new; end; $function$;

REVOKE ALL ON FUNCTION "public"."set_updated_at"() FROM "anon", "authenticated", "service_role";

ALTER TABLE "public"."card_reviews"
  ADD CONSTRAINT "card_reviews_translation_id_fkey" FOREIGN KEY (translation_id) REFERENCES public.card_translations(id) ON DELETE CASCADE;

ALTER TABLE "public"."card_relations"
  ADD CONSTRAINT "card_relations_card_id_fkey" FOREIGN KEY (card_id) REFERENCES public.cards(id) ON DELETE CASCADE;

ALTER TABLE "public"."card_relations"
  ADD CONSTRAINT "card_relations_related_card_id_fkey" FOREIGN KEY (related_card_id) REFERENCES public.cards(id) ON DELETE CASCADE;

ALTER TABLE "public"."card_translations"
  ADD CONSTRAINT "card_translations_card_id_fkey" FOREIGN KEY (card_id) REFERENCES public.cards(id) ON DELETE CASCADE;

ALTER TABLE "public"."episodes"
  ADD CONSTRAINT "episodes_media_asset_id_fkey" FOREIGN KEY (media_asset_id) REFERENCES public.media_assets(id) ON DELETE SET NULL;

ALTER TABLE "public"."profiles"
  ADD CONSTRAINT "profiles_id_fkey" FOREIGN KEY (id) REFERENCES auth.users(id) ON DELETE CASCADE;

ALTER TABLE "public"."card_reviews"
  ADD CONSTRAINT "card_reviews_actor_id_fkey" FOREIGN KEY (actor_id) REFERENCES public.profiles(id) ON DELETE SET NULL;

ALTER TABLE "public"."episodes"
  ADD CONSTRAINT "episodes_season_id_fkey" FOREIGN KEY (season_id) REFERENCES public.seasons(id) ON DELETE CASCADE;

ALTER TABLE "public"."seasons"
  ADD CONSTRAINT "seasons_series_id_fkey" FOREIGN KEY (series_id) REFERENCES public.series(id) ON DELETE CASCADE;

ALTER TABLE "public"."series_categories"
  ADD CONSTRAINT "series_categories_category_id_fkey" FOREIGN KEY (category_id) REFERENCES public.categories(id) ON DELETE CASCADE;

ALTER TABLE "public"."series_categories"
  ADD CONSTRAINT "series_categories_series_id_fkey" FOREIGN KEY (series_id) REFERENCES public.series(id) ON DELETE CASCADE;

ALTER TABLE "public"."video_categories"
  ADD CONSTRAINT "video_categories_category_id_fkey" FOREIGN KEY (category_id) REFERENCES public.categories(id) ON DELETE CASCADE;

ALTER TABLE "public"."videos"
  ADD CONSTRAINT "videos_media_asset_id_fkey" FOREIGN KEY (media_asset_id) REFERENCES public.media_assets(id) ON DELETE SET NULL;

ALTER TABLE "public"."cards"
  ADD CONSTRAINT "cards_video_id_fkey" FOREIGN KEY (video_id) REFERENCES public.videos(id) ON DELETE CASCADE;

ALTER TABLE "public"."video_categories"
  ADD CONSTRAINT "video_categories_video_id_fkey" FOREIGN KEY (video_id) REFERENCES public.videos(id) ON DELETE CASCADE;

CREATE INDEX audit_log_actor_id_at_idx ON public.audit_log USING btree (actor_id, at DESC);

CREATE INDEX audit_log_entity_type_entity_id_at_idx ON public.audit_log USING btree (entity_type, entity_id, at DESC);

CREATE INDEX audit_log_film_id_at_idx ON public.audit_log USING btree (film_id, at DESC);

CREATE INDEX card_reviews_translation_id_created_at_idx ON public.card_reviews USING btree (translation_id, created_at DESC);

CREATE INDEX cards_video_id_appears_at_seconds_idx ON public.cards USING btree (video_id, appears_at_seconds);

CREATE INDEX episodes_season_id_idx ON public.episodes USING btree (season_id);

CREATE INDEX profiles_roles_idx ON public.profiles USING gin (roles);

CREATE INDEX seasons_series_id_idx ON public.seasons USING btree (series_id);

CREATE INDEX series_status_created_at_idx ON public.series USING btree (status, created_at DESC);

CREATE INDEX videos_status_created_at_idx ON public.videos USING btree (status, created_at DESC);

CREATE TRIGGER on_auth_user_created
  AFTER INSERT ON auth.users
  FOR EACH ROW
  EXECUTE FUNCTION public.handle_new_user();

CREATE TRIGGER audit_no_truncate
  BEFORE TRUNCATE ON public.audit_log
  FOR EACH STATEMENT
  EXECUTE FUNCTION public.audit_log_immutable();

CREATE TRIGGER audit_no_update
  BEFORE DELETE OR UPDATE ON public.audit_log
  FOR EACH ROW
  EXECUTE FUNCTION public.audit_log_immutable();

CREATE TRIGGER card_translations_updated
  BEFORE UPDATE ON public.card_translations
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

CREATE TRIGGER cards_updated
  BEFORE UPDATE ON public.cards
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

CREATE TRIGGER episodes_updated
  BEFORE UPDATE ON public.episodes
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

CREATE TRIGGER media_assets_updated
  BEFORE UPDATE ON public.media_assets
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

CREATE TRIGGER series_updated
  BEFORE UPDATE ON public.series
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

CREATE TRIGGER videos_updated
  BEFORE UPDATE ON public.videos
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

CREATE POLICY "read own profile" ON "public"."profiles"
  FOR SELECT
  TO PUBLIC
  USING ((auth.uid() = id));

GRANT EXECUTE ON FUNCTION "public"."audit_log_immutable"() TO PUBLIC;

REVOKE ALL ON FUNCTION "public"."audit_log_immutable"() FROM "postgres";

GRANT EXECUTE ON FUNCTION "public"."audit_log_immutable"() TO "postgres";

GRANT EXECUTE ON FUNCTION "public"."handle_new_user"() TO PUBLIC;

REVOKE ALL ON FUNCTION "public"."handle_new_user"() FROM "postgres";

GRANT EXECUTE ON FUNCTION "public"."handle_new_user"() TO "postgres";

GRANT EXECUTE ON FUNCTION "public"."set_updated_at"() TO PUBLIC;

REVOKE ALL ON FUNCTION "public"."set_updated_at"() FROM "postgres";

GRANT EXECUTE ON FUNCTION "public"."set_updated_at"() TO "postgres";

REVOKE ALL ON SEQUENCE "public"."audit_log_id_seq" FROM "service_role";

GRANT SELECT, USAGE ON SEQUENCE "public"."audit_log_id_seq" TO "service_role";

REVOKE ALL ON TABLE "public"."audit_log" FROM "anon";

GRANT MAINTAIN, REFERENCES, TRIGGER, TRUNCATE ON TABLE "public"."audit_log" TO "anon";

REVOKE ALL ON TABLE "public"."audit_log" FROM "authenticated";

GRANT MAINTAIN, REFERENCES, TRIGGER, TRUNCATE ON TABLE "public"."audit_log" TO "authenticated";

REVOKE ALL ON TABLE "public"."audit_log" FROM "postgres";

GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."audit_log" TO "postgres";

GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."audit_log" TO "service_role";

REVOKE ALL ON TABLE "public"."card_relations" FROM "anon";

GRANT MAINTAIN, REFERENCES, TRIGGER, TRUNCATE ON TABLE "public"."card_relations" TO "anon";

REVOKE ALL ON TABLE "public"."card_relations" FROM "authenticated";

GRANT MAINTAIN, REFERENCES, TRIGGER, TRUNCATE ON TABLE "public"."card_relations" TO "authenticated";

REVOKE ALL ON TABLE "public"."card_relations" FROM "postgres";

GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."card_relations" TO "postgres";

GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."card_relations" TO "service_role";

REVOKE ALL ON TABLE "public"."card_reviews" FROM "anon";

GRANT MAINTAIN, REFERENCES, TRIGGER, TRUNCATE ON TABLE "public"."card_reviews" TO "anon";

REVOKE ALL ON TABLE "public"."card_reviews" FROM "authenticated";

GRANT MAINTAIN, REFERENCES, TRIGGER, TRUNCATE ON TABLE "public"."card_reviews" TO "authenticated";

REVOKE ALL ON TABLE "public"."card_reviews" FROM "postgres";

GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."card_reviews" TO "postgres";

GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."card_reviews" TO "service_role";

REVOKE ALL ON TABLE "public"."card_translations" FROM "anon";

GRANT MAINTAIN, REFERENCES, TRIGGER, TRUNCATE ON TABLE "public"."card_translations" TO "anon";

REVOKE ALL ON TABLE "public"."card_translations" FROM "authenticated";

GRANT MAINTAIN, REFERENCES, TRIGGER, TRUNCATE ON TABLE "public"."card_translations" TO "authenticated";

REVOKE ALL ON TABLE "public"."card_translations" FROM "postgres";

GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."card_translations" TO "postgres";

GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."card_translations" TO "service_role";

REVOKE ALL ON TABLE "public"."cards" FROM "anon";

GRANT MAINTAIN, REFERENCES, TRIGGER, TRUNCATE ON TABLE "public"."cards" TO "anon";

REVOKE ALL ON TABLE "public"."cards" FROM "authenticated";

GRANT MAINTAIN, REFERENCES, TRIGGER, TRUNCATE ON TABLE "public"."cards" TO "authenticated";

REVOKE ALL ON TABLE "public"."cards" FROM "postgres";

GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."cards" TO "postgres";

GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."cards" TO "service_role";

REVOKE ALL ON TABLE "public"."categories" FROM "anon";

GRANT MAINTAIN, REFERENCES, TRIGGER, TRUNCATE ON TABLE "public"."categories" TO "anon";

REVOKE ALL ON TABLE "public"."categories" FROM "authenticated";

GRANT MAINTAIN, REFERENCES, TRIGGER, TRUNCATE ON TABLE "public"."categories" TO "authenticated";

REVOKE ALL ON TABLE "public"."categories" FROM "postgres";

GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."categories" TO "postgres";

GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."categories" TO "service_role";

REVOKE ALL ON TABLE "public"."episodes" FROM "anon";

GRANT MAINTAIN, REFERENCES, TRIGGER, TRUNCATE ON TABLE "public"."episodes" TO "anon";

REVOKE ALL ON TABLE "public"."episodes" FROM "authenticated";

GRANT MAINTAIN, REFERENCES, TRIGGER, TRUNCATE ON TABLE "public"."episodes" TO "authenticated";

REVOKE ALL ON TABLE "public"."episodes" FROM "postgres";

GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."episodes" TO "postgres";

GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."episodes" TO "service_role";

REVOKE ALL ON TABLE "public"."media_assets" FROM "anon";

GRANT MAINTAIN, REFERENCES, TRIGGER, TRUNCATE ON TABLE "public"."media_assets" TO "anon";

REVOKE ALL ON TABLE "public"."media_assets" FROM "authenticated";

GRANT MAINTAIN, REFERENCES, TRIGGER, TRUNCATE ON TABLE "public"."media_assets" TO "authenticated";

REVOKE ALL ON TABLE "public"."media_assets" FROM "postgres";

GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."media_assets" TO "postgres";

GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."media_assets" TO "service_role";

REVOKE ALL ON TABLE "public"."profiles" FROM "anon";

GRANT MAINTAIN, REFERENCES, TRIGGER, TRUNCATE ON TABLE "public"."profiles" TO "anon";

REVOKE ALL ON TABLE "public"."profiles" FROM "authenticated";

GRANT MAINTAIN, REFERENCES, TRIGGER, TRUNCATE ON TABLE "public"."profiles" TO "authenticated";

REVOKE ALL ON TABLE "public"."profiles" FROM "postgres";

GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."profiles" TO "postgres";

GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."profiles" TO "service_role";

REVOKE ALL ON TABLE "public"."seasons" FROM "anon";

GRANT MAINTAIN, REFERENCES, TRIGGER, TRUNCATE ON TABLE "public"."seasons" TO "anon";

REVOKE ALL ON TABLE "public"."seasons" FROM "authenticated";

GRANT MAINTAIN, REFERENCES, TRIGGER, TRUNCATE ON TABLE "public"."seasons" TO "authenticated";

REVOKE ALL ON TABLE "public"."seasons" FROM "postgres";

GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."seasons" TO "postgres";

GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."seasons" TO "service_role";

REVOKE ALL ON TABLE "public"."series" FROM "anon";

GRANT MAINTAIN, REFERENCES, TRIGGER, TRUNCATE ON TABLE "public"."series" TO "anon";

REVOKE ALL ON TABLE "public"."series" FROM "authenticated";

GRANT MAINTAIN, REFERENCES, TRIGGER, TRUNCATE ON TABLE "public"."series" TO "authenticated";

REVOKE ALL ON TABLE "public"."series" FROM "postgres";

GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."series" TO "postgres";

GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."series" TO "service_role";

REVOKE ALL ON TABLE "public"."series_categories" FROM "anon";

GRANT MAINTAIN, REFERENCES, TRIGGER, TRUNCATE ON TABLE "public"."series_categories" TO "anon";

REVOKE ALL ON TABLE "public"."series_categories" FROM "authenticated";

GRANT MAINTAIN, REFERENCES, TRIGGER, TRUNCATE ON TABLE "public"."series_categories" TO "authenticated";

REVOKE ALL ON TABLE "public"."series_categories" FROM "postgres";

GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."series_categories" TO "postgres";

GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."series_categories" TO "service_role";

REVOKE ALL ON TABLE "public"."video_categories" FROM "anon";

GRANT MAINTAIN, REFERENCES, TRIGGER, TRUNCATE ON TABLE "public"."video_categories" TO "anon";

REVOKE ALL ON TABLE "public"."video_categories" FROM "authenticated";

GRANT MAINTAIN, REFERENCES, TRIGGER, TRUNCATE ON TABLE "public"."video_categories" TO "authenticated";

REVOKE ALL ON TABLE "public"."video_categories" FROM "postgres";

GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."video_categories" TO "postgres";

GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."video_categories" TO "service_role";

REVOKE ALL ON TABLE "public"."videos" FROM "anon";

GRANT MAINTAIN, REFERENCES, TRIGGER, TRUNCATE ON TABLE "public"."videos" TO "anon";

REVOKE ALL ON TABLE "public"."videos" FROM "authenticated";

GRANT MAINTAIN, REFERENCES, TRIGGER, TRUNCATE ON TABLE "public"."videos" TO "authenticated";

REVOKE ALL ON TABLE "public"."videos" FROM "postgres";

GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."videos" TO "postgres";

GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."videos" TO "service_role";

ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT MAINTAIN, REFERENCES, TRIGGER, TRUNCATE ON TABLES TO "anon";

ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT MAINTAIN, REFERENCES, TRIGGER, TRUNCATE ON TABLES TO "authenticated";

