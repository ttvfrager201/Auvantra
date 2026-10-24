# Deploying and moving AgentOS

The repository is portable between machines and Node/Docker hosts. No source file contains your project URL, publishable key, current preview URL, or Codespaces path. Configure each deployment through its environment.

## Required settings

| Setting                    | Purpose                                                         |
| -------------------------- | --------------------------------------------------------------- |
| `APP_URL`                  | Exact externally visible origin, e.g. `https://app.example.com` |
| `SUPABASE_URL`             | Supabase project API URL                                        |
| `SUPABASE_PUBLISHABLE_KEY` | Public/publishable API key; no privileged key required          |
| `AGENTOS_DATA_DIR`         | Writable persistent path for simulator content                  |

Older `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` settings are accepted as server fallbacks. Prefer the unprefixed variables for reusable Docker images: the server reads them at runtime. The optional browser SDK helper uses `NEXT_PUBLIC_` build-time values; the current authentication flow does not use that helper.

## Node deployment

Use Node 24. Install with `npm ci`, set the environment, build with `npm run build`, and run `npm start`. Put HTTPS/reverse-proxy routing in front of the app on a public host. Set `APP_URL` to the browser-visible origin, rather than an internal container hostname. Only that origin is accepted for API mutations.

## Docker deployment

1. Copy the repository to the new machine or clone its Git repository.
2. Create `.env.local` from `.env.example` and fill in that host's values.
3. Run `npx supabase login`, then `npm run supabase:config -- --push` to configure that host’s Site URL and callbacks.
4. Run `docker compose up --build -d`.

The image contains the compiled app and runs as a non-root user. Secrets and database contents are not baked into it. The named `agentos_data` volume stores the SQLite database, its write-ahead log, and simulator content. Do not use `docker compose down -v` unless you intend to delete that content.

For an already-built image, supply the same environment values and mount a writable volume at `/data`. Changing the server Supabase settings requires restarting/recreating the container, not rebuilding its image.

## Move an existing deployment

Supabase accounts, sessions, organizations, membership, and employee settings remain in the selected Supabase project. Keep the same project settings to retain those identities. The local task/knowledge data needs a separate transfer.

For Compose, stop app writes and make a consistent volume backup:

```bash
docker compose stop app
docker compose run --rm --no-deps --entrypoint tar app -czf - -C /data . > agentos-data.tar.gz
docker compose start app
```

Copy the archive privately to the new host. After configuring/building its app image, restore into its volume before starting the app:

```bash
docker compose build
docker compose run --rm --no-deps --entrypoint tar -T app -xzf - -C /data < agentos-data.tar.gz
docker compose up -d
```

For a plain Node deployment, stop the app and copy the entire configured data directory, including SQLite WAL files. Transfer environment values separately; they are deliberately not committed. Treat database backups as private customer data.

## Current deployment boundary

Run one application replica with persistent local storage. A static export has no authentication/API backend, and ephemeral serverless disks cannot retain the simulator database. PostgreSQL-backed task storage and durable jobs are later work; authentication setup alone does not remove those constraints.

A different Supabase project is a different identity database. Applying the schema to a new project does not copy users or remap old simulator IDs. Use Supabase's documented migration/backup procedures if changing database providers/projects.
