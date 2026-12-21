# Deploying the Genesis backend to the VPS

| | |
|---|---|
| Server | Hostzop VPS, `157.20.173.174` |
| Login user | `azureuser` (needs `sudo`) |
| Public URL | `https://genesisbackend.qmarkdesk.com` |
| App folder on the server | `/opt/genesis` |

## How it runs

```text
Internet ──443/80──► Caddy (HTTPS, automatic Let's Encrypt certificate)
                       │
                       ▼
                     api  (Express, port 5000, internal only)
                                                     ┌──► Supabase (database)
                     worker (FFmpeg encoder) ────────┤
                                                     └──► DigitalOcean Spaces + CDN
```

Everything runs with Docker Compose from [`docker-compose.prod.yml`](docker-compose.prod.yml):

| Service | What it does |
|---|---|
| `caddy` | Terminates HTTPS for the domain and proxies to the API. Gets and renews the certificate itself. |
| `api` | The REST API. Not published on any host port; only Caddy reaches it. |
| `worker` | Polls `encoding_jobs`, encodes HLS with FFmpeg, uploads releases to Spaces. |
| `migrate` | One-off job that runs the knex migrations against Supabase. Runs during every deploy. |

The database (Supabase) and media storage (Spaces) stay where they are; the VPS only runs code.

## Before you start

- **VPS:** Ubuntu 22.04 or 24.04. At least 2 vCPU and 4 GB RAM is recommended, because the
  worker encodes video on the same machine as the API.
- **Disk:** the worker keeps the source video, every audio track, and the encoded output on
  disk while a job runs. Keep free space of at least **3× the size of the largest source film**.
- **DNS:** an `A` record `genesisbackend.qmarkdesk.com → 157.20.173.174` at the DNS provider of
  `qmarkdesk.com`. Caddy cannot get a certificate until this resolves. Check it with:
  `nslookup genesisbackend.qmarkdesk.com`
- **Ports:** 80 and 443 must be open in the Hostzop control panel firewall (if it has one). The
  setup script opens them in the server's own firewall.
- **Secrets at hand:** Supabase URL, anon key, service-role key and database connection string;
  DigitalOcean Spaces key, secret, bucket, endpoint and CDN URL.

## First deployment (once)

### 1. Prepare the server

From your computer (PowerShell, Git Bash or macOS/Linux terminal), in this repository:

```bash
scp deploy/setup-server.sh azureuser@157.20.173.174:~
ssh azureuser@157.20.173.174
bash ~/setup-server.sh
```

The script:

1. Updates the system and turns on automatic security updates.
2. Installs Docker Engine and the Compose plugin, and adds `azureuser` to the `docker` group.
3. Enables the firewall (`ufw`), allowing SSH, 80 and 443 only, and starts `fail2ban`.
4. Adds a 2 GB swap file on machines with less than 4 GB RAM, so Docker builds are not killed.
5. Creates `/opt/genesis` and a **GitHub deploy key**, then prints the public key and waits.

When it waits: on GitHub open **pmqmark/first_century_genesis_backend › Settings › Deploy keys ›
Add deploy key**, paste the printed key (read-only), save, and press Enter on the server. The
script clones the repository into `/opt/genesis` and creates `/opt/genesis/.env` from the template.

Then **log out and log back in**, so the `docker` group membership applies.

### 2. Fill in the production settings

```bash
nano /opt/genesis/.env
```

All variables are described in [`deploy/env.production.example`](deploy/env.production.example).
Points to watch:

- `CORS_ORIGINS`: the exact origins of the viewer and admin frontends, comma-separated, for
  example `https://watch.example.com,https://admin.example.com`.
- `SUPABASE_URL`: `https://<project-ref>.supabase.co`. The project ref is the ID in the
  dashboard address (`supabase.com/dashboard/project/<project-ref>`).
- `SUPABASE_ANON_KEY` and `SUPABASE_SERVICE_ROLE_KEY`: Project Settings › **API Keys** ›
  **Legacy API Keys** tab. Use the `anon` and `service_role` keys, not the newer
  `sb_publishable_…`/`sb_secret_…` keys.
- `DATABASE_URL`: the **Connect** button at the top of the project dashboard › Connection String ›
  Type **URI** › **Session pooler**. Replace `[YOUR-PASSWORD]` with the database password (reset it
  under Project Settings › Database if unknown) and URL-encode special characters in it
  (`@` → `%40`, `#` → `%23`, `/` → `%2F`). Do not use the direct `db.<project>.supabase.co`
  string: that host is IPv6-only, and many VPS have no IPv6, so migrations would fail to connect.
- `DO_SPACES_CDN_URL`: the public CDN base URL, not the Spaces API endpoint.
- `WORKER_CPUS`: how many cores FFmpeg may use. Never more than the VPS has; leave at least one
  for the API (2 on a 4-core VPS, for example).
- Put single quotes around any value that contains `$` or `#`.

### 3. Deploy

```bash
bash /opt/genesis/deploy/deploy.sh
```

This builds the images, runs migrations, starts everything, waits for the API health check, and
then checks `https://genesisbackend.qmarkdesk.com/health`. The first build takes a few minutes.

### 4. Check it

```bash
curl https://genesisbackend.qmarkdesk.com/health        # {"status":"ok"}
cd /opt/genesis && docker compose -f docker-compose.prod.yml ps
```

### 5. Allow browser uploads to Spaces

The admin frontend uploads media straight to Spaces with presigned URLs, and the viewer loads
playlists from the CDN, so the Space needs a CORS rule (DigitalOcean › Spaces › your Space ›
Settings › CORS):

| Origin | Methods | Headers |
|---|---|---|
| admin frontend origin | `PUT`, `GET`, `HEAD` | `*` |
| viewer frontend origin | `GET`, `HEAD` | `*` |

## Everyday operations

All commands below run on the server in `/opt/genesis`. To shorten them:

```bash
alias dc='docker compose -f /opt/genesis/docker-compose.prod.yml --env-file /opt/genesis/.env'
```

### Deploy new code

**Normally you do nothing:** merging a pull request into `main` deploys it through the
[release pipeline](#release-pipeline-github-actions).

Manual fallback, for when GitHub Actions is unavailable: this builds the images on the server.

- **From your computer** (Git Bash, macOS, Linux): `bash deploy/remote-deploy.sh`
- **From PowerShell:** `ssh -t azureuser@157.20.173.174 "bash /opt/genesis/deploy/deploy.sh"`
- **On the server:** `bash /opt/genesis/deploy/deploy.sh`

Options: `BRANCH=development` builds another branch, `SKIP_MIGRATIONS=1` skips migrations, and
`SKIP_PULL=1` builds whatever is checked out.

### Logs, restarts, status

```bash
dc ps                       # status and health
dc logs -f api              # API logs (also: worker, caddy)
dc restart worker           # restart one service
dc --profile tools run --rm migrate   # run migrations by hand
```

Logs rotate automatically (5 × 10 MB per service).

### Roll back

- **Automatic:** if a new version does not become healthy, `deploy.sh` starts the previous version
  again by itself and the deploy fails (the last healthy version is recorded in
  `/opt/genesis/.deploy-state`).
- **By hand:** GitHub › Actions › *Build and deploy* › Run workflow, and enter the commit SHA of the
  last good version as `ref`. It is rebuilt (mostly from cache) and deployed like any release.
- **Without GitHub:**

  ```bash
  cd /opt/genesis
  git log --oneline -10               # find the last good commit
  git checkout <commit>
  SKIP_PULL=1 SKIP_MIGRATIONS=1 bash deploy/deploy.sh
  ```

Migrations are not rolled back automatically. Undo a migration only if it is actually the cause
(`dc --profile tools run --rm migrate npx knex migrate:rollback --knexfile knexfile.ts`), because
rolling back can drop data.

### Encoding jobs

- A job is tried up to **3 times**. Its last error is in `encoding_jobs.error_message`.
- If the worker crashes, the job's heartbeat stops and another attempt picks it up within about
  5 minutes. A normal restart or deploy hands the job back at once without using an attempt.
- Watch progress with `dc logs -f worker`.

## Release pipeline (GitHub Actions)

```text
pull request ──► CI: typecheck, build, Docker build        (.github/workflows/ci.yml)
      │ merge
      ▼
push to main ──► 1. typecheck + build
                 2. build api, worker and migrate images, push to GHCR tagged with the commit SHA
                 3. SSH to the server: check out that commit, pull the images, run migrations,
                    start, wait for health; on failure start the previous version again
                 4. public check of https://genesisbackend.qmarkdesk.com/health
                                                           (.github/workflows/deploy.yml)
```

- Images live in GitHub's container registry at
  `ghcr.io/pmqmark/first_century_genesis_backend/{api,worker,migrate}:<commit sha>`. The server
  does not build anything, so deploys are fast and every release can be redeployed exactly.
- The server is logged in to GHCR only during a deploy, with the workflow's temporary token.
  No long-lived registry password is stored on it.
- Deploys never overlap: a push made during a deploy waits for it.
- Redeploy or roll back: Actions › *Build and deploy* › Run workflow, with a branch or commit SHA.

### One-time setup

1. **SSH key for GitHub Actions.** Create it in your `.ssh` folder, never inside the repository.

   PowerShell (Windows PowerShell drops a plain `""`, hence `'""'`):

   ```powershell
   ssh-keygen -t ed25519 -N '""' -f "$HOME\.ssh\genesis-actions" -C github-actions
   Get-Content "$HOME\.ssh\genesis-actions.pub" | ssh azureuser@157.20.173.174 "cat >> ~/.ssh/authorized_keys"
   ssh -i "$HOME\.ssh\genesis-actions" azureuser@157.20.173.174 "echo ok"   # prints ok, no password
   ```

   Command Prompt (cmd, prompt looks like `C:\Users\you>`):

   ```bat
   mkdir "%USERPROFILE%\.ssh" 2>nul
   ssh-keygen -t ed25519 -N "" -f "%USERPROFILE%\.ssh\genesis-actions" -C github-actions
   type "%USERPROFILE%\.ssh\genesis-actions.pub" | ssh azureuser@157.20.173.174 "cat >> ~/.ssh/authorized_keys"
   ssh -i "%USERPROFILE%\.ssh\genesis-actions" azureuser@157.20.173.174 "echo ok"
   ```

   Git Bash, macOS or Linux:

   ```bash
   ssh-keygen -t ed25519 -N "" -f ~/.ssh/genesis-actions -C github-actions
   ssh-copy-id -i ~/.ssh/genesis-actions.pub azureuser@157.20.173.174
   ```

2. **Production environment.** GitHub › repository › Settings › Environments › New environment,
   named exactly `production`. Add two **environment secrets**:

   | Secret | Value |
   |---|---|
   | `VPS_SSH_KEY` | the whole private key, including the `BEGIN` and `END` lines |
   | `VPS_KNOWN_HOSTS` | the output of `ssh-keyscan 157.20.173.174` |

   In PowerShell, these copy each value to the clipboard:

   ```powershell
   Get-Content "$HOME\.ssh\genesis-actions" -Raw | Set-Clipboard     # VPS_SSH_KEY
   ssh-keyscan 157.20.173.174 2>$null | Set-Clipboard                # VPS_KNOWN_HOSTS
   ```

   In cmd: `clip < "%USERPROFILE%\.ssh\genesis-actions"` and
   `ssh-keyscan 157.20.173.174 2>nul | clip`.

   Then delete the private key file (`$HOME\.ssh\genesis-actions`); GitHub keeps its own copy.

   Optional: under the environment's **Deployment protection rules**, add *Required reviewers*,
   so every production deploy waits for someone to approve it.

3. **Packages permission.** The workflow pushes images with its built-in token. If the first run
   fails at *Build and push images* with `denied` or `permission_denied`, an organization owner
   must allow it: Organization › Settings › Packages (package creation), and Organization ›
   Settings › Actions › General › Workflow permissions › *Read and write permissions*.

4. **Branch protection (recommended).** Settings › Branches › add a rule for `main`: require a
   pull request, and require the status checks *Typecheck and build* and *Docker images build*.
   Then nothing reaches production without passing CI.

The first pipeline run moves the server from the images it built itself to the registry images.
Nothing else changes; `.env` and the certificates are kept.

## Troubleshooting

| Symptom | Likely cause and fix |
|---|---|
| `https://` does not answer; `dc logs caddy` shows certificate errors | The DNS record does not point at `157.20.173.174` yet, or ports 80/443 are blocked in the Hostzop panel. Fix it, then `dc restart caddy`. |
| `502 Bad Gateway` | The API container is down or unhealthy: `dc ps`, `dc logs api`. A missing or invalid variable in `.env` makes it exit at startup with `Invalid environment variables`. |
| Browser shows a CORS error | Add the frontend origin to `CORS_ORIGINS`, then `dc up -d api`. |
| Migrations fail with `ENETUNREACH` or a timeout | `DATABASE_URL` uses the IPv6-only direct host. Use the Session pooler string. |
| Jobs stay `queued` | The worker is not running: `dc ps worker`, `dc logs worker`. |
| A job fails with a disk-space error | Free space on the server (`df -h`, `docker system prune`) or enlarge the disk. |
| Docker build is killed | The machine ran out of memory. Make sure swap is on (`swapon --show`). |

## Security notes

- `.env` holds the Supabase service-role key, which bypasses all database security. Keep it at
  `chmod 600`, never commit it, and rotate the key if it leaks.
- Only ports 22, 80 and 443 are open. The API listens on the internal Docker network only.
- Once key-based SSH login works, consider turning off SSH password login
  (`PasswordAuthentication no` in `/etc/ssh/sshd_config`, then `sudo systemctl reload ssh`).
- The containers run as the unprivileged `node` user.

## Render

The [`Dockerfile`](Dockerfile) also works on Render. The API is its last stage, so a Render
**Web Service** builds the API by default. Set `TRUST_PROXY=1` there. The worker needs its own
Render **Background Worker** with Dockerfile path `./Dockerfile.worker`.
