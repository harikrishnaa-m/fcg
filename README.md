# First Century Genesis Backend

Backend for a public video-on-demand experience with films, episodes, scenes,
cards, hotspots, multilingual audio, multilingual subtitles, and a
DigitalOcean Spaces/ CDN delivery pipeline.

For the frontend-specific public API handoff, see
[VIEWER_INTEGRATION.md](VIEWER_INTEGRATION.md).

## Architecture

```text
Admin UI
  |
  | 1. Request presigned upload URL
  v
DigitalOcean Spaces (source video and audio)
  |
  | 2. Create encoding job
  v
FFmpeg worker
  |
  | 3. Encode and publish versioned HLS release
  v
DigitalOcean Spaces + CDN
  |
  | 4. Public master.m3u8, segments, subtitles, and JSON metadata
  v
Viewer frontend
```

The Express API stores film and interactive-content data in Supabase. Large
media files do not pass through Express; the browser uploads them directly to
Spaces using presigned URLs.

## Local setup

### Requirements

- Node.js
- PostgreSQL/Supabase database
- DigitalOcean Spaces bucket
- FFmpeg for the encoding worker

### Install and configure

```bash
npm install
copy .env.example .env
```

Fill `.env` with the real values for the local environment. Never commit
`.env`, service-role keys, database passwords, Spaces secrets, or Mux private
keys.

Important Spaces variables:

```env
DO_SPACES_KEY=
DO_SPACES_SECRET=
DO_SPACES_ENDPOINT=https://blr1.digitaloceanspaces.com
DO_SPACES_REGION=blr1
DO_SPACES_BUCKET=
DO_SPACES_CDN_URL=https://your-cdn-host.example
```

`DO_SPACES_CDN_URL` must be the public CDN/base URL that serves the release
objects. It should not be confused with the Spaces API endpoint.

### Run the API

```bash
npm run dev
```

The API listens on `PORT` and exposes a health check at:

```text
GET /health
```

### Run the encoding worker

The worker continuously polls for queued encoding jobs (FFmpeg and ffprobe must
be on the `PATH`):

```bash
npm run worker
```

A failed job is retried up to 3 times. A job whose worker stops is handed back
to the queue: at once on a normal stop, or after about 5 minutes without a
heartbeat after a crash. When no audio track was uploaded for a film, the
source video's own sound becomes its only audio rendition.

### Build and start

```bash
npm run build
npm start
```

Apply the database migrations (needs `DATABASE_URL` in `.env`):

```bash
npm run migrate
```

## Deployment

Production runs on a VPS with Docker Compose: Caddy for HTTPS, the API, and
the FFmpeg worker. Every merge into `main` is typechecked, built into images
in GitHub Actions, pushed to GHCR and deployed, with an automatic rollback if
the new version is unhealthy. Pull requests run the same checks first. See
[DEPLOYMENT.md](DEPLOYMENT.md) for the full setup and everyday operations.

The `Dockerfile` has three stages: `build`, `worker` and `api`. The API is the
last stage, so hosts that build without a target (such as Render) get the API.
`Dockerfile.worker` builds the worker alone.

Publishing a release runs the timeline validation first. A release whose
timeline has errors is refused with `409` and the validation report.

## Complete film workflow

### 1. Create the film and content

An administrator creates the film/video record and adds the content that the
viewer will see:

- Film title, description, poster, runtime, and release state
- Seasons and episodes, when applicable
- Scenes with start and end times
- Shots and timeline anchors
- Cards and localized card content
- Hotspots and card references
- Subtitle tracks and translations

Cards are connected to scenes through timeline placements. The placement stores
the card ID, an anchor type of `scene`, and the scene ID. Cards can also
reference other cards through the card-reference data.

### 2. Request a video upload URL

The admin client calls:

```text
POST /api/admin/releases/films/:filmId/sources/video
```

Example request:

```json
{
  "filename": "film-master.mp4",
  "content_type": "video/mp4"
}
```

The API creates a `media_assets` row and returns:

- `media_asset_id`
- `object_key`
- `upload_url`

The admin browser uploads the video directly to `upload_url` with an HTTP
`PUT`. The source object is stored under a film-specific path similar to:

```text
sources/<film-id>/video/<unique-id>-film-master.mp4
```

### 3. Upload alternate audio languages

For every audio language, call:

```text
POST /api/admin/releases/films/:filmId/sources/audio
```

Example:

```json
{
  "filename": "film-hindi.m4a",
  "content_type": "audio/mp4",
  "language": "hi",
  "label": "Hindi",
  "is_default": false
}
```

Repeat this for each language. Each request creates:

- A source `media_assets` row
- An `audio_tracks` row associated with the film
- A presigned upload URL

The default/original audio should have `is_default: true`. Only one track
should be selected as the default by the admin workflow.

### 4. Import and publish subtitles

Subtitle files are handled separately from the video and audio source files.
The subtitle workflow is:

1. Import the original English SRT/VTT.
2. Parse and validate the cues.
3. Snap timing to the project's video timing grid.
4. Translate into one or more locales.
5. Review and correct translations.
6. Publish each approved subtitle track.

Published subtitles are available through the public subtitle API and are also
exported into a release as:

```text
subtitles/en.vtt
subtitles/hi.vtt
subtitles/es.vtt
```

### 5. Encode the film

After the source video upload has completed, create an encoding job:

```text
POST /api/admin/releases/films/:filmId/encode
```

Example:

```json
{
  "source_video_id": "<media_asset_id returned by the video upload request>"
}
```

The API validates that the source belongs to the film and creates an
`encoding_jobs` row. The worker then:

1. Downloads the source video and audio objects from Spaces.
2. Converts video to constant 24 FPS.
3. Encodes HLS fragmented MP4 video.
4. Uses approximately 20-second segments and forced 20-second keyframes.
5. Encodes each alternate audio language as a separate HLS audio playlist.
6. Creates a master playlist with `EXT-X-MEDIA` audio entries.
7. Exports timeline, card, subtitle, and release metadata files.
8. Uploads the release to a new immutable version directory.

The output is versioned so a new encode does not overwrite an existing
release:

```text
films/<film-id>/v1/
films/<film-id>/v2/
```

Typical release contents include:

```text
master.m3u8
video/index.m3u8
video/init.mp4
video/segment-00000.m4s
audio/en/index.m3u8
audio/hi/index.m3u8
timeline.json
cards.en.json
cards.hi.json
subtitles/en.vtt
subtitles/hi.vtt
metadata.json
```

### 6. Monitor encoding

Encoding jobs and their releases can be inspected with:

```text
GET /api/admin/releases/films/:filmId/encode
GET /api/admin/releases/films/:filmId/releases
```

The worker records job and release status in Supabase. A release must have a
valid master playlist and CDN URL before it can be published.

### 7. Publish a release

Publish the selected release with:

```text
POST /api/admin/releases/films/:filmId/releases/:releaseId/publish
```

Publishing makes that release the active public version and unpublishes the
previous release for the same film. Draft films and draft releases remain
hidden from public viewer APIs.

## Viewer workflow

The viewer does not need to sign in and does not need a viewer token.

### Browse films

The frontend can request public catalog and film data:

```text
GET /api/home
GET /api/films/:id
GET /api/films/:id/languages
GET /api/films/:id/timeline
```

Only listed/released content should be shown by the public queries.

### Fetch the playback URL

```text
GET /api/videos/:id/play
GET /api/episodes/:id/play
```

The API checks that the video is published and returns the published CDN
master playlist:

```json
{
  "url": "https://your-cdn-host.example/films/<film-id>/v1/master.m3u8",
  "expires_in": null
}
```

The frontend passes this URL to an HLS-capable player. The CDN serves the
master playlist, video segments, and alternate audio playlists directly.
Language switching is handled from the HLS `EXT-X-MEDIA` entries.

Because the viewer experience is public, published CDN URLs are intentionally
shareable. Access control is retained for administration, uploads, encoding,
content editing, subtitle publishing, and release publishing.

### Handle audio in the viewer

Audio is delivered as separate HLS renditions rather than being permanently
mixed into the video stream. The release worker creates one audio playlist for
each uploaded language and lists them in `master.m3u8` using HLS
`EXT-X-MEDIA` entries. Each entry contains the language code, display label,
playlist URI, and whether it is the default track.

The viewer workflow is:

1. Load the `master.m3u8` URL returned by the playback API.
2. Let the HLS player read the available audio tracks from the master
   playlist.
3. Display the player-provided audio-language selector.
4. Start with the track marked as default, normally the original audio.
5. When the viewer selects another language, switch the audio rendition
   without restarting the video.
6. Keep the selected audio track synchronized with the same video timeline.

The frontend should not fetch audio files individually or attempt to merge
audio and video itself. The player requests the selected audio playlist and
its segments from the CDN. For Safari, native HLS can be used; for browsers
without native HLS, use an HLS player library such as hls.js and populate the
language selector from the player's audio-track events.

If a requested language is unavailable, the player should keep the current
audio track selected and allow the viewer to choose another track. The
backend must always publish at least one valid audio rendition for a playable
release.

### Fetch interactive content

The player can load:

```text
GET /api/films/:id/timeline
GET /api/videos/:id/content
GET /api/videos/:id/cards
GET /api/films/:id/scenes/:sceneId/cards
GET /api/films/:id/cards/:cardId/references
```

The video is the playback clock. The frontend uses timeline timestamps to
display scenes, cards, and hotspots. Pause-only cards should be shown when the
player is paused at their configured anchor time.

### Fetch subtitles

The frontend first gets available languages:

```text
GET /api/videos/:id/subtitles
```

Then it loads a selected language:

```text
GET /api/videos/:id/subtitles/:locale/vtt
```

The player attaches the returned WebVTT track to the video element and changes
tracks when the viewer selects another language.

## Endpoint examples

The examples below show the response shapes used by the current API. IDs,
timestamps, URLs, and arrays are representative; production responses contain
the records and localized data configured for the requested film.

### Health and catalog

#### `GET /health`

```json
{
  "status": "ok"
}
```

#### `GET /api/home`

```json
{
  "locale": "en",
  "items": [
    {
      "id": "film-uuid",
      "title": "The First Century",
      "description": "A historical documentary.",
      "poster_url": "https://cdn.example.com/posters/film-uuid.jpg",
      "runtime_ms": 7200000,
      "release_status": "released",
      "can_play": true
    }
  ]
}
```

#### `GET /api/languages`

```json
{
  "default": "en",
  "languages": [
    { "locale": "en", "label": "English" },
    { "locale": "hi", "label": "Hindi" }
  ]
}
```

#### `GET /api/ui-text?locale=en`

```json
{
  "locale": "en",
  "strings": {
    "play": "Play",
    "pause": "Pause"
  },
  "fallback_keys": []
}
```

#### `GET /api/categories`

```json
[
  {
    "id": "category-uuid",
    "name": "History",
    "slug": "history"
  }
]
```

#### `GET /api/videos?page=1&limit=20`

```json
{
  "page": 1,
  "limit": 20,
  "total": 1,
  "items": [
    {
      "id": "film-uuid",
      "title": "The First Century",
      "slug": "the-first-century",
      "description": "A historical documentary.",
      "thumbnail_url": "https://cdn.example.com/thumbnails/film-uuid.jpg",
      "release_year": 2026,
      "maturity_rating": "U"
    }
  ]
}
```

#### `GET /api/videos/:id`

```json
{
  "id": "film-uuid",
  "title": "The First Century",
  "slug": "the-first-century",
  "description": "A historical documentary.",
  "thumbnail_url": "https://cdn.example.com/thumbnails/film-uuid.jpg",
  "categories": [
    {
      "category": {
        "id": "category-uuid",
        "name": "History",
        "slug": "history"
      }
    }
  ]
}
```

#### `GET /api/series`

```json
[
  {
    "id": "series-uuid",
    "title": "First Century Series",
    "slug": "first-century-series",
    "description": "The complete series.",
    "poster_url": "https://cdn.example.com/posters/series-uuid.jpg",
    "release_year": 2026,
    "maturity_rating": "U"
  }
]
```

#### `GET /api/series/:id`

```json
{
  "id": "series-uuid",
  "title": "First Century Series",
  "slug": "first-century-series",
  "seasons": [
    {
      "id": "season-uuid",
      "season_number": 1,
      "title": "Season 1",
      "episodes": [
        {
          "id": "episode-uuid",
          "episode_number": 1,
          "title": "Episode 1",
          "description": "The opening episode.",
          "thumbnail_url": "https://cdn.example.com/thumbnails/episode-uuid.jpg",
          "duration_seconds": 3600
        }
      ]
    }
  ]
}
```

#### `GET /api/films/:id`

```json
{
  "id": "film-uuid",
  "title": "The First Century",
  "description": "A historical documentary.",
  "runtime_ms": 7200000,
  "release_status": "released",
  "can_play": true,
  "poster_url": "https://cdn.example.com/posters/film-uuid.jpg"
}
```

#### `GET /api/films/:id/languages`

```json
{
  "default": "en",
  "languages": [
    { "locale": "en", "label": "English" },
    { "locale": "hi", "label": "Hindi" }
  ]
}
```

#### `GET /api/film-seasons/:id`

```json
{
  "id": "season-uuid",
  "title": "Season 1",
  "episodes": [
    {
      "id": "episode-uuid",
      "title": "Episode 1",
      "status": "published",
      "runtime_ms": 3600000
    }
  ]
}
```

#### `GET /api/films/:id/study?locale=en`

```json
{
  "film": {
    "id": "film-uuid",
    "title": "The First Century",
    "can_play": true
  },
  "locale": "en",
  "general": [
    {
      "id": "group-uuid",
      "scene_id": null,
      "name": "Discussion",
      "description": "General discussion prompts.",
      "prompts": ["What stood out to you?"]
    }
  ],
  "scenes": [
    {
      "scene": {
        "id": "scene-uuid",
        "title": "Opening",
        "start_ms": 0,
        "end_ms": 120000
      },
      "groups": []
    }
  ]
}
```

#### `GET /api/topics`

```json
{
  "items": [
    {
      "id": "topic-uuid",
      "name": "History",
      "film_count": 12
    }
  ]
}
```

#### `GET /api/topics/:topicId`

```json
{
  "id": "topic-uuid",
  "name": "History",
  "films": [
    {
      "id": "film-uuid",
      "title": "The First Century",
      "poster_url": "https://cdn.example.com/posters/film-uuid.jpg",
      "can_play": true
    }
  ]
}
```

### Admin media upload and release examples

All `/api/admin` examples require an administrator access token with the
appropriate permission. The upload URL is temporary and should be used
immediately by the browser.

#### `POST /api/admin/releases/films/:filmId/sources/video`

Request:

```json
{
  "filename": "film-master.mp4",
  "content_type": "video/mp4"
}
```

Response: `201 Created`

```json
{
  "media_asset_id": "video-asset-uuid",
  "object_key": "sources/film-uuid/video/unique-film-master.mp4",
  "upload_url": "https://blr1.digitaloceanspaces.com/kma-award/sources/film-uuid/video/unique-film-master.mp4?X-Amz-Algorithm=..."
}
```

The browser then uploads the bytes directly:

```http
PUT <upload_url>
Content-Type: video/mp4

<video bytes>
```

#### `POST /api/admin/releases/films/:filmId/sources/audio`

Request:

```json
{
  "filename": "film-hindi.m4a",
  "content_type": "audio/mp4",
  "language": "hi",
  "label": "Hindi",
  "is_default": false
}
```

Response: `201 Created`

```json
{
  "track": {
    "id": "audio-track-uuid",
    "film_id": "film-uuid",
    "media_asset_id": "audio-asset-uuid",
    "language": "hi",
    "label": "Hindi",
    "is_default": false
  },
  "upload_url": "https://blr1.digitaloceanspaces.com/kma-award/sources/film-uuid/audio/unique-film-hindi.m4a?X-Amz-Algorithm=..."
}
```

#### `POST /api/admin/releases/films/:filmId/encode`

Request:

```json
{
  "source_video_id": "video-asset-uuid"
}
```

Response: `202 Accepted`

```json
{
  "id": "encoding-job-uuid",
  "film_id": "film-uuid",
  "source_video_id": "video-asset-uuid",
  "status": "queued",
  "created_at": "2026-12-21T12:00:00.000Z"
}
```

#### `GET /api/admin/releases/films/:filmId/encode`

```json
[
  {
    "id": "encoding-job-uuid",
    "film_id": "film-uuid",
    "status": "completed",
    "error_message": null,
    "created_at": "2026-12-21T12:00:00.000Z",
    "completed_at": "2026-12-21T12:18:00.000Z",
    "film_releases": [
      {
        "id": "release-uuid",
        "version": 1,
        "status": "draft",
        "cdn_master_url": "https://cdn.example.com/films/film-uuid/v1/master.m3u8"
      }
    ]
  }
]
```

#### `GET /api/admin/releases/films/:filmId/releases`

```json
[
  {
    "id": "release-uuid",
    "film_id": "film-uuid",
    "version": 1,
    "status": "draft",
    "master_object_key": "films/film-uuid/v1/master.m3u8",
    "cdn_master_url": "https://cdn.example.com/films/film-uuid/v1/master.m3u8",
    "published_at": null
  }
]
```

#### `POST /api/admin/releases/films/:filmId/releases/:releaseId/publish`

Response:

```json
{
  "id": "release-uuid",
  "film_id": "film-uuid",
  "version": 1,
  "status": "published",
  "master_object_key": "films/film-uuid/v1/master.m3u8",
  "cdn_master_url": "https://cdn.example.com/films/film-uuid/v1/master.m3u8",
  "published_at": "2026-12-21T12:25:00.000Z",
  "warnings": 0
}
```

If the film's timeline has errors, publishing is refused with `409 Conflict`:

```json
{
  "message": "The timeline has errors; fix them before publishing",
  "validation": { "ok": false, "errors": 1, "warnings": 0, "issues": [], "stats": {} }
}
```

### Playback and audio examples

#### `GET /api/videos/:id/play`

```json
{
  "url": "https://cdn.example.com/films/film-uuid/v1/master.m3u8",
  "expires_in": null
}
```

#### `GET /api/episodes/:id/play`

```json
{
  "url": "https://cdn.example.com/films/film-uuid/v1/master.m3u8",
  "expires_in": null
}
```

The HLS master playlist returned by these endpoints contains the available
audio languages. A representative section looks like this:

```text
#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="audio",NAME="English",LANGUAGE="en",DEFAULT=YES,AUTOSELECT=YES,URI="audio/en/index.m3u8"
#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="audio",NAME="Hindi",LANGUAGE="hi",DEFAULT=NO,AUTOSELECT=YES,URI="audio/hi/index.m3u8"
#EXT-X-STREAM-INF:BANDWIDTH=2500000,RESOLUTION=1920x1080,CODECS="avc1.640028,mp4a.40.2",AUDIO="audio"
video/index.m3u8
```

The player reads these entries and requests only the selected audio playlist.
The API does not return audio bytes or combine audio tracks on the frontend.

### Timeline and interactive-content examples

#### `GET /api/films/:id/timeline`

```json
{
  "film_id": "film-uuid",
  "scenes": [
    {
      "id": "scene-uuid",
      "start_ms": 0,
      "end_ms": 120000,
      "shots": [
        {
          "id": "shot-uuid",
          "start_ms": 0,
          "end_ms": 30000
        }
      ],
      "placements": [
        {
          "id": "placement-uuid",
          "card_id": "card-uuid",
          "anchor_type": "scene",
          "anchor_scene_id": "scene-uuid",
          "anchor_ms": null
        }
      ]
    }
  ]
}
```

#### `GET /api/videos/:id/content?locale=en&type=card`

```json
[
  {
    "id": "card-uuid",
    "type": "card",
    "locale": "en",
    "title": "Important context",
    "subtitle": "Background information",
    "body": "Additional information shown to the viewer."
  }
]
```

#### `GET /api/videos/:id/cards?locale=hi`

```json
[
  {
    "id": "card-uuid",
    "type": "card",
    "locale": "hi",
    "title": "महत्वपूर्ण संदर्भ",
    "subtitle": "पृष्ठभूमि की जानकारी",
    "body": "दर्शक के लिए अतिरिक्त जानकारी।"
  }
]
```

#### `GET /api/films/:id/scenes/:sceneId/cards?locale=en`

```json
{
  "scene_id": "scene-uuid",
  "cards": [
    {
      "id": "card-uuid",
      "title": "Important context",
      "subtitle": "Background information",
      "anchor_ms": 45000,
      "fallback": false
    }
  ]
}
```

#### `GET /api/films/:id/cards/:cardId/references?locale=en`

```json
{
  "card": {
    "id": "card-uuid",
    "title": "Important context"
  },
  "references": [
    {
      "id": "referenced-card-uuid",
      "title": "Related person",
      "kinds": ["related"]
    }
  ]
}
```

### Subtitle examples

#### `GET /api/videos/:id/subtitles`

```json
[
  {
    "locale": "en",
    "label": "English",
    "kind": "subtitles",
    "default": true,
    "url": "/api/videos/film-uuid/subtitles/en/vtt"
  },
  {
    "locale": "hi",
    "label": "Hindi",
    "kind": "subtitles",
    "default": false,
    "url": "/api/videos/film-uuid/subtitles/hi/vtt"
  }
]
```

#### `GET /api/videos/:id/subtitles/:locale/vtt`

Response headers:

```http
Content-Type: text/vtt; charset=utf-8
```

Response body:

```text
WEBVTT

00:00:00.000 --> 00:00:04.000
Welcome to the film.

00:00:04.000 --> 00:00:08.000
This is the opening scene.
```

### Authenticated progress examples

These endpoints require the signed-in user's access token and are not needed
for anonymous playback.

#### `GET /api/continue-watching?locale=en`

```json
{
  "items": [
    {
      "film": {
        "id": "film-uuid",
        "title": "The First Century",
        "can_play": true
      },
      "position_ms": 1800000,
      "duration_ms": 7200000,
      "percent": 25,
      "updated_at": "2026-12-21T12:30:00.000Z"
    }
  ]
}
```

#### `GET /api/films/:id/progress`

```json
{
  "position_ms": 1800000,
  "duration_ms": 7200000,
  "completed": false,
  "updated_at": "2026-12-21T12:30:00.000Z"
}
```

#### `PUT /api/films/:id/progress`

Request:

```json
{
  "position_ms": 1850000,
  "duration_ms": 7200000,
  "completed": false
}
```

Response:

```json
{
  "position_ms": 1850000,
  "duration_ms": 7200000,
  "completed": false
}
```

#### `DELETE /api/films/:id/progress`

Response:

```http
204 No Content
```

## Public and protected API boundaries

### Public viewer APIs

- Catalog and released film metadata
- Timeline, scenes, cards, hotspots, and card references
- Published subtitle tracks
- Published CDN playback URLs

### Authenticated user APIs

Progress and personalized playback history remain user-specific:

- Continue watching
- Read progress
- Save progress
- Delete progress

### Admin APIs

All `/api/admin` routes remain protected. This includes:

- Film and scene editing
- Card and timeline editing
- Subtitle import, translation, review, and publishing
- Source video/audio upload URL generation
- Encoding job creation
- Release inspection
- Release publishing

## Storage and caching notes

- Keep source objects private if possible.
- Make only published release objects publicly readable through the CDN.
- Use immutable versioned release paths and long CDN cache lifetimes.
- Do not overwrite files inside a published version.
- Configure the CDN/object metadata with correct content types:
  - `.m3u8`: `application/vnd.apple.mpegurl`
  - `.m4s`: `video/iso.segment`
  - `.mp4`: `video/mp4`
  - `.vtt`: `text/vtt; charset=utf-8`
  - `.json`: `application/json`
- Configure CORS on the Space/CDN for the frontend origin.

## Useful commands

```bash
npm run dev       # API development server
npm run worker    # FFmpeg encoding worker
npm run build     # TypeScript build
npm start         # Compiled API server
```

## Postman handover

Import these files from the [`postman/`](postman)
folder into Postman:

- [`first-century-genesis.postman_collection.json`](postman/first-century-genesis.postman_collection.json)
- [`first-century-genesis.local.postman_environment.json`](postman/first-century-genesis.local.postman_environment.json)

The collection has separate **Admin** and **Viewer** folders.

### Complete Postman run order

Run the Admin requests in this order:

1. **Authentication > Admin login**
2. **Create film and content > Create film**
3. Optional: create and attach a season
4. Save English film metadata and any translations
5. Create scenes
6. Create the card/content item
7. Save English and translated card content
8. Place the card on a scene with the scene anchor and optional hotspot
9. Import English subtitles
10. Add, confirm, and publish translated subtitles
11. Request the video upload URL and upload the video binary
12. Request one audio upload URL per language and upload each audio binary
13. Create the encoding job
14. Keep `npm run worker` running while the job is processed
15. Publish the video record after the worker marks its source media ready
16. Mark the film as released and listed
17. List releases and publish the completed release
18. Use the **Viewer** folder to browse the film, load the master playlist,
    switch audio, load subtitles, and fetch cards/timeline data

The collection captures IDs after each create request, so later requests use
`{{film_id}}`, `{{season_id}}`, `{{scene_id}}`, `{{card_id}}`,
`{{source_video_id}}`, `{{encoding_job_id}}`, and `{{release_id}}`
automatically. Requests marked **optional** can be skipped when the project
does not use seasons or a particular language.

### Automated variables and tokens

1. Select the imported `First Century Genesis - Local` environment.
2. Set `baseurl`, `admin_email`, and `admin_password`.
3. Run **Admin > Authentication > Admin login**.
4. The test script stores `access_token` and `refresh_token` automatically.
5. The collection sends `Authorization: Bearer {{access_token}}` on protected
   admin requests.
6. Upload URL requests automatically store `source_video_id`,
   `source_audio_id`, `video_upload_url`, and `audio_upload_url`.
7. The encoding request stores `encoding_job_id`.
8. The release-list request stores the newest `release_id`.

The Viewer folder deliberately does not send an authorization header for public
catalog, playback, audio, timeline, card, and subtitle requests. The optional
progress requests use the stored access token because progress belongs to a
signed-in user.

### Uploading binary media

Postman cannot automatically select a local file from a collection script.
After running **Request video upload URL** or **Request audio upload URL**:

1. Open the corresponding **Upload ... bytes to Spaces** request.
2. Confirm the generated `{{video_upload_url}}` or `{{audio_upload_url}}`.
3. Select the media file under **Body > binary**.
4. Send the request.
5. Repeat the audio upload requests for every language.

The collection includes all fields required by the release upload and encoding
workflow, including film metadata, season metadata, film translations, scene
times, card metadata, card presentation fields, card links, scene placement
anchors, hotspots, subtitle content/reasons, subtitle translations,
confirmation options, filename, content type, audio language, audio label,
default-audio selection, source video ID, locale, and progress fields.

When creating a new film, do not send `media_asset_id: null`. Omit
`media_asset_id` until the source video has been uploaded and the worker has
marked it ready. The collection follows this order and attaches the real
`{{source_video_id}}` during the later publish-video request.

The worker marks downloaded source media as ready after successful download.
This allows the subsequent film publish operation to pass the backend's
media-readiness check.
