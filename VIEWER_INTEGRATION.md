# First Century Genesis Viewer Integration

This document is the frontend handoff for the public viewer experience. It
describes every endpoint that the viewer can use to browse films, play video,
switch audio languages, load subtitles, render scenes/cards/hotspots, and
optionally save signed-in viewing progress.

## 1. Viewer access model

All catalog, film, playback, timeline, card, and subtitle endpoints are
public. The viewer does not need to sign in and the frontend must not attach an
authorization token to these requests.

Only the progress endpoints are user-specific and require a signed-in user's
Supabase access token:

- Continue watching
- Read progress
- Save progress
- Delete progress

Administration, uploads, encoding, editing, subtitle publishing, and release
publishing are not viewer APIs.

## 2. Base URL and common rules

Use one configurable API base URL:

```text
http://localhost:5000
```

Production example:

```text
https://api.example.com
```

Every endpoint below is relative to that base URL. For example:

```text
GET {baseUrl}/api/home?locale=en
```

Common request headers:

```http
Accept: application/json
```

For JSON requests, use:

```http
Content-Type: application/json
```

GET requests do not have request bodies. Public viewer requests do not need an
`Authorization` header.

Supported interface/content locales currently include:

```text
en
es
hi
```

Use `en` when no user preference has been selected. The backend may return
English fallback content when the requested locale is not available.

## 3. Recommended frontend startup flow

When the application starts:

1. Request `GET /api/languages`.
2. Select the user's preferred locale.
3. Request `GET /api/ui-text?locale=<locale>`.
4. Request `GET /api/home?locale=<locale>`.
5. Render the featured film, seasons, people, topics, and study content.

When the user opens a film:

1. Request `GET /api/films/:id?locale=<locale>`.
2. Request `GET /api/films/:id/languages`.
3. Request `GET /api/films/:id/timeline?locale=<locale>`.
4. Request `GET /api/videos/:id/subtitles`.
5. Request `GET /api/videos/:id/play`.
6. Give the returned HLS URL to the video player.
7. Add subtitle tracks from the subtitle response.
8. Use the timeline response to display scenes, cards, and hotspots.
9. Optionally request `GET /api/films/:id/study?locale=<locale>` for study mode.

## 4. Health and interface configuration

### `GET /health`

Checks that the API is running.

Response `200`:

```json
{
  "status": "ok"
}
```

### `GET /api/languages`

Returns interface languages that are complete enough to use in the application
and login screens.

Response `200`:

```json
{
  "default": "en",
  "languages": [
    {
      "locale": "en",
      "label": "English"
    },
    {
      "locale": "hi",
      "label": "Hindi"
    }
  ]
}
```

Fields:

- `default`: default interface locale.
- `languages[].locale`: locale code to send to other endpoints.
- `languages[].label`: display label.

### `GET /api/ui-text?locale=<locale>`

Returns live UI strings. English is used as a fallback for missing
translations.

Query parameters:

- `locale`: optional supported locale. Defaults to `en`.

Response `200`:

```json
{
  "locale": "hi",
  "strings": {
    "play": "चलाएं",
    "pause": "रोकें",
    "select_audio": "ऑडियो भाषा चुनें"
  },
  "fallback_keys": [
    "some.key.without.hindi.translation"
  ]
}
```

- `strings`: map from UI key to translated value.
- `fallback_keys`: keys served from a fallback locale.

## 5. Home and catalog

### `GET /api/home?locale=<locale>`

Returns the main home-page payload.

Response `200`:

```json
{
  "locale": "en",
  "ui_languages": ["en", "hi"],
  "featured": {
    "id": "film-uuid",
    "title": "The First Century",
    "description": "A historical documentary.",
    "poster_url": "https://cdn.example.com/posters/film-uuid.jpg",
    "runtime_ms": 7200000,
    "release_status": "released",
    "can_play": true
  },
  "seasons": [
    {
      "id": "season-uuid",
      "slug": "season-1",
      "number": 1,
      "title": "Season 1",
      "description": "The first season.",
      "films": [
        {
          "id": "film-uuid",
          "title": "The First Century",
          "can_play": true,
          "release_status": "released"
        }
      ]
    }
  ],
  "people": [
    {
      "id": "person-card-uuid",
      "name": "Historical figure",
      "summary": "Profile summary."
    }
  ],
  "scenes": {
    "film": {
      "id": "film-uuid",
      "title": "The First Century"
    },
    "total": 3,
    "items": [
      {
        "id": "scene-uuid",
        "title": "Opening",
        "start_ms": 0,
        "end_ms": 120000
      }
    ]
  },
  "topics": [
    {
      "id": "topic-uuid",
      "name": "History",
      "summary": "Historical context."
    }
  ],
  "study": [
    {
      "id": "group-uuid",
      "film_id": "film-uuid",
      "scene_id": "scene-uuid",
      "name": "Discussion",
      "description": "Discussion prompts.",
      "prompts": ["What stood out to you?"]
    }
  ]
}
```

`featured` can be `null`. `seasons`, `people`, `topics`, and `study` can be
empty arrays.

### `GET /api/categories`

Response `200`:

```json
[
  {
    "id": "category-uuid",
    "name": "History",
    "slug": "history"
  }
]
```

### `GET /api/videos?page=<page>&limit=<limit>&category_id=<id>&search=<text>`

Lists published catalog videos.

Query parameters:

- `page`: optional page number, normally `1`.
- `limit`: optional page size.
- `category_id`: optional category filter.
- `search`: optional title search.

Response `200`:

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
      "maturity_rating": "U",
      "created_at": "2026-12-21T12:00:00.000Z"
    }
  ]
}
```

### `GET /api/videos/:id`

Returns a published catalog video and its categories.

Response `200`:

```json
{
  "id": "film-uuid",
  "title": "The First Century",
  "slug": "the-first-century",
  "description": "A historical documentary.",
  "thumbnail_url": "https://cdn.example.com/thumbnails/film-uuid.jpg",
  "release_year": 2026,
  "maturity_rating": "U",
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

### `GET /api/series`

Response `200`:

```json
[
  {
    "id": "series-uuid",
    "title": "First Century Series",
    "slug": "first-century-series",
    "description": "The complete series.",
    "poster_url": "https://cdn.example.com/posters/series-uuid.jpg",
    "banner_url": "https://cdn.example.com/banners/series-uuid.jpg",
    "release_year": 2026,
    "maturity_rating": "U"
  }
]
```

### `GET /api/series/:id`

Response `200`:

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

## 6. Film pages and discovery

### `GET /api/films/:id?locale=<locale>`

`:id` may be a film UUID or supported film slug.

Response `200`:

```json
{
  "id": "film-uuid",
  "title": "The First Century",
  "description": "A historical documentary.",
  "poster_url": "https://cdn.example.com/posters/film-uuid.jpg",
  "runtime_ms": 7200000,
  "release_status": "released",
  "can_play": true,
  "locale": "en",
  "requested_locale": "en",
  "synopsis": "A detailed historical documentary.",
  "timeline_label": "Film timeline",
  "cast": [
    {
      "id": "person-uuid",
      "name": "Historical figure",
      "character_name": null
    }
  ],
  "scenes": [
    {
      "id": "scene-uuid",
      "title": "Opening",
      "start_ms": 0,
      "end_ms": 120000
    }
  ],
  "topics": [
    {
      "id": "topic-uuid",
      "name": "History",
      "summary": "Historical context."
    }
  ],
  "languages": {
    "available": ["en", "hi"],
    "default": "en",
    "requested_available": true
  }
}
```

Before a film is released, `scenes` and `topics` can be empty and
`can_play` can be `false`.

### `GET /api/films/:id/languages`

Returns available viewer content languages for the film.

Response `200`:

```json
{
  "default": "en",
  "languages": [
    {
      "locale": "en",
      "label": "English"
    },
    {
      "locale": "hi",
      "label": "Hindi"
    }
  ]
}
```

This endpoint describes film content/interface availability. Audio tracks are
ultimately exposed by the HLS master playlist, and subtitle tracks are exposed
by the subtitle endpoint.

### `GET /api/film-seasons/:id?locale=<locale>`

`:id` can be a season UUID or slug.

Response `200`:

```json
{
  "id": "season-uuid",
  "slug": "season-1",
  "number": 1,
  "title": "Season 1",
  "description": "The first season.",
  "locale": "en",
  "films": [
    {
      "id": "film-uuid",
      "title": "The First Century",
      "release_status": "released",
      "can_play": true
    }
  ],
  "timeline": [
    {
      "order": 1,
      "film_id": "film-uuid",
      "title": "The First Century",
      "label": "Film timeline",
      "status": "released",
      "release_date": "2026-12-21"
    }
  ]
}
```

### `GET /api/topics?locale=<locale>`

Response `200`:

```json
{
  "locale": "en",
  "items": [
    {
      "id": "topic-uuid",
      "name": "History",
      "summary": "Historical context.",
      "fallback": false,
      "card_count": 4,
      "film_count": 2
    }
  ]
}
```

### `GET /api/topics/:topicId?locale=<locale>`

Response `200`:

```json
{
  "locale": "en",
  "topic": {
    "id": "topic-uuid",
    "name": "History",
    "summary": "Historical context.",
    "body": "Long-form topic explanation."
  },
  "films": [
    {
      "film": {
        "id": "film-uuid",
        "title": "The First Century",
        "can_play": true
      },
      "cards": [
        {
          "id": "card-uuid",
          "kind": "event",
          "appears_at": "00:00:45",
          "anchor_ms": 45000,
          "title": "Opening context",
          "subtitle": "Background information",
          "locale": "en",
          "fallback": false
        }
      ]
    }
  ]
}
```

## 7. Playback and audio

### `GET /api/videos/:id/play`

Returns the public HLS master playlist URL for a published film.

Response `200`:

```json
{
  "url": "https://cdn.example.com/films/film-uuid/v1/master.m3u8",
  "expires_in": null
}
```

### `GET /api/episodes/:id/play`

Returns the public HLS master playlist URL for a published episode.

Response shape is the same:

```json
{
  "url": "https://cdn.example.com/films/film-uuid/v1/master.m3u8",
  "expires_in": null
}
```

### HLS player integration

The frontend must pass `url` to an HLS-capable player. Do not download the
playlist with application code and do not combine audio files manually.

Example using hls.js:

```ts
const response = await fetch(`${baseUrl}/api/videos/${filmId}/play`);
const { url } = await response.json();

const video = document.querySelector("video")!;
const hls = new Hls();
hls.loadSource(url);
hls.attachMedia(video);

hls.on(Hls.Events.MANIFEST_PARSED, (_event, data) => {
  // data.audioTracks contains the language tracks from EXT-X-MEDIA.
});
```

Safari and some Apple platforms can use native HLS:

```ts
if (video.canPlayType("application/vnd.apple.mpegurl")) {
  video.src = url;
}
```

### Audio language behavior

The master playlist contains a separate HLS audio rendition for each uploaded
language. A representative playlist section is:

```text
#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="audio",NAME="English",LANGUAGE="en",DEFAULT=YES,AUTOSELECT=YES,URI="audio/en/index.m3u8"
#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="audio",NAME="Hindi",LANGUAGE="hi",DEFAULT=NO,AUTOSELECT=YES,URI="audio/hi/index.m3u8"
#EXT-X-STREAM-INF:BANDWIDTH=2500000,AUDIO="audio"
video/index.m3u8
```

The frontend should:

1. Load only `master.m3u8`.
2. Read audio tracks from the HLS player.
3. Display each track's label and language.
4. Start with the track marked `DEFAULT=YES`.
5. Switch the selected audio rendition through the player API.
6. Keep the video position unchanged when changing audio.

With hls.js, audio switching is typically:

```ts
const trackIndex = hls.audioTracks.findIndex(
  (track) => track.lang === "hi"
);

if (trackIndex >= 0) {
  hls.audioTrack = trackIndex;
}
```

The viewer should retain the current audio selection when navigating within the
film. If a selected language is unavailable, fall back to the default track.

### Playback errors

`404` means the film/episode is not publicly available.

`409` means the record is published but a published release is not available
yet:

```json
{
  "message": "Published release is not available yet"
}
```

## 8. Timeline, scenes, cards, and hotspots

### `GET /api/films/:id/timeline?locale=<locale>`

Returns the complete live interactive timeline for a released film.

Response `200`:

```json
{
  "schema": 1,
  "film": "the-first-century",
  "version": null,
  "source": "live",
  "locale": "en",
  "subtitle_locale": "en",
  "fps": 24,
  "duration_ms": 7200000,
  "generated_at": "2026-12-21T12:00:00.000Z",
  "scenes": [
    {
      "id": "scene-uuid",
      "index": 0,
      "start_ms": 0,
      "end_ms": 120000,
      "title": "Opening"
    }
  ],
  "shots": [
    {
      "id": "shot-uuid",
      "scene_id": "scene-uuid",
      "start_ms": 0,
      "end_ms": 30000
    }
  ],
  "cues": [
    {
      "line_no": 1,
      "start_ms": 0,
      "end_ms": 4000,
      "text": "Welcome to the film."
    }
  ],
  "placements": [
    {
      "id": "placement-uuid",
      "card": "card-uuid",
      "layer": "in_scene",
      "start_ms": 0,
      "end_ms": 120000,
      "hotspot": null
    },
    {
      "id": "placement-uuid-2",
      "card": "card-uuid-2",
      "layer": "on_screen",
      "start_ms": 45000,
      "end_ms": 50000,
      "hotspot": {
        "x": 0.72,
        "y": 0.35
      }
    }
  ],
  "cards": {
    "card-uuid": {
      "kind": "event",
      "title": "Opening context",
      "subtitle": "Background information",
      "overview": ["Context shown to the viewer."],
      "on_screen": "Opening context",
      "facts": [],
      "questions": ["What stood out to you?"],
      "sources": [],
      "images": [],
      "picture": null,
      "links": [
        {
          "to_id": "related-card-uuid",
          "kind": "related"
        }
      ],
      "locale": "en",
      "fallback": false
    }
  }
}
```

Important fields:

- `fps`: media timing grid, currently `24`.
- `duration_ms`: film duration.
- `scenes`: scene boundaries in milliseconds.
- `shots`: optional shot boundaries.
- `cues`: subtitle-aligned timeline cues.
- `placements`: when and where a card is displayed.
- `layer = "in_scene"`: scene-level card, normally shown in the scene panel.
- `layer = "on_screen"`: time-based overlay/card.
- `hotspot`: normalized coordinates from `0` to `1`; `null` means no hotspot.
- `cards`: dictionary keyed by card ID.
- `fallback`: `true` means English or another fallback locale was used.

### Timeline rendering algorithm

Use the video element's current time as the source of truth:

```ts
const positionMs = video.currentTime * 1000;
```

For each placement:

```ts
const active = positionMs >= placement.start_ms &&
               positionMs < placement.end_ms;
```

Render the referenced card from `timeline.cards[placement.card]`.

Pause-only UI can be implemented by checking `video.paused` before showing an
active card. Do not use a separate timer as the playback clock.

### `GET /api/films/:id/scenes/:sceneId/cards?locale=<locale>`

Returns cards associated with one scene.

Response `200`:

```json
{
  "scene_id": "scene-uuid",
  "cards": [
    {
      "id": "card-uuid",
      "kind": "event",
      "title": "Opening context",
      "subtitle": "Background information",
      "overview": ["Context shown to the viewer."],
      "on_screen": null,
      "facts": [],
      "questions": [],
      "sources": [],
      "images": [],
      "picture": null,
      "links": [],
      "locale": "en",
      "fallback": false
    }
  ]
}
```

### `GET /api/films/:id/cards/:cardId/references?locale=<locale>`

Returns a card and cards connected to it.

Response `200`:

```json
{
  "card": {
    "id": "card-uuid",
    "kind": "event",
    "title": "Opening context",
    "subtitle": "Background information",
    "overview": [],
    "facts": [],
    "questions": [],
    "sources": [],
    "links": []
  },
  "references": [
    {
      "id": "related-card-uuid",
      "kind": "person",
      "title": "Related person",
      "direction": "outgoing",
      "kinds": ["related"]
    }
  ]
}
```

`direction` can be `outgoing`, `incoming`, or `both`.

### `GET /api/videos/:id/content?locale=<locale>&type=<type>`

Returns live content items for a published video.

Supported `type` values:

```text
card
article
backstory
profile
group
ui_text
topic
```

Response `200` is an array:

```json
[
  {
    "id": "content-uuid",
    "type": "article",
    "video_id": "film-uuid",
    "locale": "en",
    "fallback": false,
    "title": "Background",
    "summary": "Short summary.",
    "body": "Long-form content.",
    "sources": [],
    "links": []
  }
]
```

### `GET /api/videos/:id/cards?locale=<locale>`

Equivalent to the content endpoint with `type=card`.

Response `200` is an array of localized live card objects:

```json
[
  {
    "id": "card-uuid",
    "type": "card",
    "video_id": "film-uuid",
    "kind": "event",
    "locale": "en",
    "fallback": false,
    "title": "Opening context",
    "subtitle": "Background information",
    "overview": [],
    "on_screen": null,
    "facts": [],
    "questions": [],
    "sources": [],
    "links": []
  }
]
```

## 9. Subtitles

### `GET /api/videos/:id/subtitles`

Returns only subtitle tracks that have been published.

Response `200`:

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

The frontend should convert relative `url` values to absolute URLs using
`baseUrl`.

### `GET /api/videos/:id/subtitles/:locale/vtt`

Returns the published WebVTT document.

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

Example frontend integration:

```ts
const track = document.createElement("track");
track.kind = "subtitles";
track.label = "Hindi";
track.srclang = "hi";
track.src = `${baseUrl}/api/videos/${videoId}/subtitles/hi/vtt`;
track.default = false;
video.appendChild(track);
```

Subtitle errors:

- `400`: unsupported locale.
- `404`: video is not published or the selected subtitle track is not
  published.

## 10. Study mode

### `GET /api/films/:id/study?locale=<locale>`

Returns live study groups attached to the film and its scenes.

Response `200`:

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
      "groups": [
        {
          "id": "scene-group-uuid",
          "scene_id": "scene-uuid",
          "name": "Scene discussion",
          "description": "Discuss this scene.",
          "prompts": ["What is the key idea?"]
        }
      ]
    }
  ]
}
```

If the film is not released, the endpoint returns `409`:

```json
{
  "message": "Study content is available once the film is released"
}
```

## 11. Optional signed-in progress

These endpoints are not required for anonymous viewing. When a user is signed
in, send:

```http
Authorization: Bearer <supabase-access-token>
```

Do not block anonymous playback when the token is absent.

### `GET /api/continue-watching?locale=<locale>`

Response `200`:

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

### `GET /api/films/:id/progress`

Response `200`:

```json
{
  "position_ms": 1800000,
  "duration_ms": 7200000,
  "completed": false,
  "updated_at": "2026-12-21T12:30:00.000Z"
}
```

If no progress exists, the endpoint returns:

```json
{
  "position_ms": 0,
  "duration_ms": null,
  "completed": false,
  "updated_at": null
}
```

### `PUT /api/films/:id/progress`

Request body:

```json
{
  "position_ms": 1850000,
  "duration_ms": 7200000,
  "completed": false
}
```

Fields:

- `position_ms`: required non-negative integer.
- `duration_ms`: optional positive integer.
- `completed`: optional boolean.

Response `200`:

```json
{
  "position_ms": 1850000,
  "duration_ms": 7200000,
  "completed": false
}
```

The backend clamps the position to the duration. When the viewer reaches
approximately 95% of the duration, the backend treats the film as completed
and resets the stored position to zero.

### `DELETE /api/films/:id/progress`

Deletes the signed-in user's progress for that film.

Response:

```http
204 No Content
```

The progress update endpoint is rate limited. The frontend should debounce
updates instead of sending a request on every `timeupdate` event. A practical
strategy is to save every 15 to 30 seconds, on pause, and when leaving the
player.

## 12. Error handling

Common error responses:

### Validation error `400`

```json
{
  "formErrors": [],
  "fieldErrors": {
    "locale": ["Invalid option: expected one of ..."]
  }
}
```

### Not found `404`

```json
{
  "message": "Film not found"
}
```

### Not released `409`

```json
{
  "message": "The film is not released yet"
}
```

### Unauthorized progress request `401`

```json
{
  "message": "Authentication required"
}
```

Viewer catalog and playback failures should display a user-friendly message
and provide navigation back to the catalog. Do not expose raw stack traces.

## 13. Caching recommendations

Safe client-side caching:

- `/api/languages`: short cache.
- `/api/ui-text`: short cache.
- Catalog and film metadata: cache by locale.
- Timeline: short cache by film and locale.
- Published HLS playlists and segments: let the CDN/player handle caching.
- Subtitle VTT: cache by film and locale.

Do not cache personalized progress responses in a shared cache. Do not cache
draft or working content in the viewer application.

## 14. Release and viewer readiness

A film is ready for public viewing only when all of the following are true:

```text
video record status       = published
film release_status       = released
film listed               = true
source media              = ready
film release              = published
CDN master playlist       = available
```

If the film appears in a catalog but playback returns `409`, the release
publishing workflow has not completed yet.

## 15. Minimal player checklist

- [ ] Configure `baseUrl`.
- [ ] Load interface languages.
- [ ] Load UI text for the selected locale.
- [ ] Load the home page.
- [ ] Load film details before opening the player.
- [ ] Request the public playback URL.
- [ ] Use an HLS-capable player.
- [ ] Populate the audio-language selector from HLS audio tracks.
- [ ] Populate subtitles from the subtitle endpoint.
- [ ] Load the timeline for released films.
- [ ] Use `video.currentTime` as the timeline clock.
- [ ] Render active placements and card data.
- [ ] Render normalized hotspots only when `hotspot` is not `null`.
- [ ] Keep playback working without authentication.
- [ ] Save progress only when a signed-in token exists.
- [ ] Debounce progress updates.
- [ ] Handle `404`, `409`, and network failures.
