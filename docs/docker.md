# Run with Docker

One image holds the server and the built client. On start it applies the
database migrations, then serves the terminal on port 3001 and Socket.IO on
3002.

## Compose file

Save this as `docker-compose.yml` next to a clone of the repo:

```yaml
services:
  db:
    image: postgres:18-alpine
    environment:
      POSTGRES_USER: profitmaker
      POSTGRES_PASSWORD: ${POSTGRES_PASSWORD}
      POSTGRES_DB: profitmaker
    volumes:
      - pgdata:/var/lib/postgresql
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U profitmaker"]
      interval: 5s
      retries: 10
    restart: unless-stopped

  profitmaker:
    build: ./profitmaker
    depends_on:
      db:
        condition: service_healthy
    environment:
      DATABASE_URL: postgres://profitmaker:${POSTGRES_PASSWORD}@db:5432/profitmaker
      API_TOKEN: ${API_TOKEN}
      ALLOWED_ORIGINS: http://localhost:3001
      KEYS_MASTER_KEY: ${KEYS_MASTER_KEY:-}
      ALLOW_REGISTRATION: ${ALLOW_REGISTRATION:-}
    ports:
      - "3001:3001"   # terminal and REST API
      - "3002:3002"   # Socket.IO (live data)
    restart: unless-stopped

volumes:
  pgdata:
```

And a `.env` beside it:

```bash
POSTGRES_PASSWORD=change-me
API_TOKEN=paste-the-output-of-openssl-rand-hex-32
# encrypts the exchange keys kept in the database; keep a copy apart from its backups
KEYS_MASTER_KEY=paste-another-output-of-openssl-rand-hex-32
```

## Start it

```bash
git clone https://github.com/suenot/profitmaker.git
docker compose up -d --build
docker compose logs -f profitmaker
```

Open `http://localhost:3001`. The yellow banner asks for the access token:
click **Enter token** and paste your `API_TOKEN`. The token opens the market and
the layout. To see balances and trade, create an account.

## Create your account and add an exchange

1. Add `ALLOW_REGISTRATION=true` to `.env` and run `docker compose up -d`.
2. In the terminal choose **Sign in**, then **Create an account**.
3. Remove the line and run `docker compose up -d` again, so that nobody else can.
4. Press **Exchange accounts** next to your name, then **Add account**. The keys go
   to the database of your server, encrypted.

Other places for the keys, such as a file, and how to change the master key:
[key-sources.md](key-sources.md).

## Demo mode

To try the terminal without exchange keys, add `PROFITMAKER_DEMO: "1"` under
the `profitmaker` service's `environment:` and run `docker compose up -d`.
The server then answers from an invented market and paper accounts (see
[Demo provider](data-providers.md#demo-provider)). A value that sits only in the
`.env` file does not reach the container. Check that demo mode is on:

```bash
curl -s http://localhost:3001/health
```

The answer must contain `"demo":true`.

To trade on paper in the terminal a demo server needs a place for accounts.
With `KEYS_MASTER_KEY` set, sign in with an email and add an account with any
key and secret (`demo`/`demo`); [key-sources.md](key-sources.md) has the steps.
Central accounts of a MarketMaker sign-in need `AUTH_INTERNAL_SECRET` (or
`EXCHANGE_KEYS_URL` with `EXCHANGE_KEYS_SECRET`), and answer 503 without it.
Through the REST API any non-empty `config.apiKey` and `config.secret` open a
paper account of their own.

Roll a demo server back only to 3.14.0 or later, or stop it. Earlier releases
have no demo mode: they ignore `PROFITMAKER_DEMO` and the terminal's mode
header and trade live with every key they can reach, including the keys the
auth service hands out for central accounts and real keys a caller sends
inline. Give a public demo its own database and either no
`AUTH_INTERNAL_SECRET` and no `EXCHANGE_KEYS_SECRET` (paper trading through
inline keys only) or an auth service whose accounts hold no real exchange keys, so a wrong image has no keys
of its own to trade with. Only a block on the server's outbound access to
exchange APIs, at the network or proxy layer, also stops real keys sent inline,
whatever image runs.

## On a server with a domain

Put a reverse proxy (Caddy, nginx, Traefik) in front and route both ports
under one host:

- `/socket.io` to port 3002
- everything else to port 3001

Then set `ALLOWED_ORIGINS=https://your-domain` and stop publishing the ports
to the outside. The client works out the socket address from the page
address: with no port in the URL it uses the same host, so the `/socket.io`
route is what makes live data work.

`docker-compose.prod.yml` in the repo is the compose we use for
terminal.marketmaker.cc. It expects our Traefik network and hostnames, so treat
it as an example, not as something to run as is.

## Updating

```bash
cd profitmaker && git pull && cd ..
docker compose up -d --build
```

Migrations run on every start. If one fails, the container stops instead of
serving a half-migrated database.

## Modules in Docker

Installed modules live in `/app/packages/server/.modules` inside the
container. Mount a named volume there if you install modules from the Module
Store, or they go away when the container is rebuilt:

```yaml
    volumes:
      - modules:/app/packages/server/.modules
```

and add `modules:` under the top-level `volumes:`. The image creates that
folder for its `bun` user, so a new named volume gets the right owner. If you
point `MODULES_DIR` somewhere else, make sure that user can write there.
