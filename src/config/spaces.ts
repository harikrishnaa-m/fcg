import { S3Client } from "@aws-sdk/client-s3";
import type { Readable } from "node:stream";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { PutObjectCommand, GetObjectCommand } from "@aws-sdk/client-s3";
import { spacesConfig } from "./env";

export function spacesClient(): S3Client {
  const config = spacesConfig();
  return new S3Client({
    endpoint: config.endpoint,
    region: config.region,
    credentials: {
      accessKeyId: config.accessKeyId,
      secretAccessKey: config.secretAccessKey,
    },
    forcePathStyle: false,
  });
}

export async function presignedUploadUrl(key: string, contentType: string) {
  const config = spacesConfig();
  return getSignedUrl(
    spacesClient(),
    new PutObjectCommand({
      Bucket: config.bucket,
      Key: key,
      ContentType: contentType,
    }),
    { expiresIn: 900 }
  );
}

export function objectUrl(key: string): string {
  const { cdnUrl } = spacesConfig();
  return `${cdnUrl.replace(/\/$/, "")}/${key
    .split("/")
    .map(encodeURIComponent)
    .join("/")}`;
}

export function getObjectCommand(key: string): GetObjectCommand {
  return new GetObjectCommand({
    Bucket: spacesConfig().bucket,
    Key: key,
  });
}

/* release files (playlists, segments, subtitles, JSON): public, because the CDN
   only serves public objects. Uploaded source masters stay private. */
export function putObjectCommand(
  key: string,
  body: Uint8Array | Readable,
  contentType: string
): PutObjectCommand {
  return new PutObjectCommand({
    Bucket: spacesConfig().bucket,
    Key: key,
    Body: body,
    ContentType: contentType,
    ACL: "public-read",
    CacheControl: "public, max-age=31536000, immutable",
  });
}

export async function presignedDownloadUrl(key: string, seconds = 3600) {
  return getSignedUrl(
    spacesClient(),
    new GetObjectCommand({ Bucket: spacesConfig().bucket, Key: key }),
    { expiresIn: seconds }
  );
}
