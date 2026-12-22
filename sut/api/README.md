# API SUT: production-like HTTP API

A system under test for BrowserStack Load Testing's HTTP reports, and a replacement for the
public demo APIs (dummyjson.com, httpbin.org, jsonplaceholder) that load-test specs used to
target. Those hosts rate-limit load tests with 429s, which broke specs that expect an exact
status code or error count. Here every outcome is chosen by the request, nothing throttles, and
the server counts what it answered so a run can be checked against it.

It is a separate Node service with no npm dependencies, like `sut/realtime`, rather than Next.js
routes: one process per pod keeps `/stats` exact, and nothing depends on the marketing site.

```shell
cd sut/api
npm start          # http :8080
npm test           # unit tests (node:test, Node 22+)
```

| Variable | Default | Meaning |
| --- | --- | --- |
| `SUT_API_PORT` | 8080 | HTTP |
| `SUT_MAX_DELAY_MS` | 30000 | Cap for every delay knob (`delayMs`, `/delay`, `/drip`, `/fault/hang`) |
| `SUT_MAX_BODY_BYTES` / `SUT_MAX_BYTES` | 10 MiB | Largest request body (bigger is a 413) / largest generated body |
| `SUT_MAX_REDIRECTS` | 20 | Longest `/redirect/<n>` chain |
| `SUT_MAX_RUNS` | 500 | Run ids `/stats` keeps before dropping the oldest |
| `SUT_KEEPALIVE_TIMEOUT_MS` | 65000 | Longer than the load balancer's idle timeout, so it never reuses a connection the server just closed |
| `SUT_TOKEN_SECRET` | random per process | JWT signing secret; set it when running more than one replica |
| `SUT_API_KEY` | `sut-demo-key` | The demo key `/api-key` accepts (published here; not a secret) |
| `SUT_BASE_PATH` | – | Path prefix to strip when served under e.g. `/sut/api` |
| `SUT_LOG` / `SUT_LOG_REQUESTS` | on / off | Start-up and error log / one line per request (off by default: at load-test rates it costs more than the request) |

`GET /` returns the full endpoint list as JSON.

## Knobs (every endpoint)

| Knob | Header | Effect |
| --- | --- | --- |
| `run` | `x-sut-run` | Run id the request is counted under in `/stats` |
| `delayMs` | `x-sut-delay-ms` | Wait before handling |
| `status` | `x-sut-status` | Answer with this status (200-599) instead of running the endpoint, e.g. `GET /products` with `x-sut-status: 503` |
| `retryAfter` | `x-sut-retry-after` | Add `Retry-After` to a 3xx / 429 / 503. **Never sent otherwise.** |
| `format` | `x-sut-format` | Error body format: `json` (default), `html`, `xml`, `text`. `Accept` is honoured too. |

The header wins over the query string. Load tools label samples by URL, so vary a knob through
its header to keep one URL, i.e. one row in the report. A bad knob value is a 400 (`BAD_KNOB`);
unknown query params are ignored.

## Errors

Every 4xx / 5xx has the same body, so captured error responses can be asserted exactly:

```json
{ "status": 404, "title": "Not Found", "type": "about:blank",
  "detail": "Product with id '9999' not found", "message": "Product with id '9999' not found",
  "code": "PRODUCT_NOT_FOUND", "requestId": "…", "details": [] }
```

`message` and `status` match dummyjson's shape. `details` lists field errors on 400 / 422.
Every response carries `X-Request-Id` (echoed when the request sends one) and
`Server-Timing: app;dur=<ms>` (time spent in the SUT, including any requested delay).

## Endpoints

### Status codes and transport

| Endpoint | Behaviour |
| --- | --- |
| `ANY /http/<code>`, `/http/<code>/<message>`, `/status/<code>` | That status (200-599). 204 / 304 have no body. 3xx carry `Location` (`?location=/path`, default `/http/200`), 401 `WWW-Authenticate`, 405 `Allow`, 206 `Content-Range`. |
| `ANY /mix?weights=200:90,500:5,404:5` | A fixed ratio per run, evenly interleaved (smooth weighted round robin, no randomness): every 100 requests give exactly 90 / 5 / 5. |
| `GET /redirect/<n>` | n redirects ending at `/http/200` (`?redirectStatus=301\|302\|303\|307\|308`, default 302). The query string, run id included, is carried to every hop. |
| `ANY /redirect-to?url=/path` | One redirect to a path on this host (absolute URLs are refused: no open redirect). |
| `GET /etag/<tag>` | `ETag`; `If-None-Match` match gives 304, a failed `If-Match` 412. |
| `ANY /delay/<ms>` | 200 after ms. |
| `GET /drip?ttfbMs=&durationMs=&chunks=&bytes=` | Headers after `ttfbMs`, then the body spread over `durationMs` (waiting vs receiving time). |
| `GET /chunked?chunks=&size=&intervalMs=` | Chunked transfer encoding, no `Content-Length`. |
| `ANY /fault/hang?ms=` | No response; the connection is closed after `ms` (default the delay cap). |
| `ANY /fault/reset` | TCP reset. |
| `ANY /fault/empty` | Connection closed with no reply. |
| `ANY /fault/truncated` | Body shorter than its `Content-Length`. |
| `ANY /fault/malformed-json` | 200 with a broken JSON body. |

### Resources (dummyjson shapes)

`/products`, `/users`, `/posts`, `/comments`, `/todos`, `/carts`: `GET` list
(`?limit=&skip=&select=&sortBy=&order=`, `limit=0` for all), `GET /<id>`, `GET /search?q=`,
`POST /add`, `PUT|PATCH|DELETE /<id>`. Plus `/products/categories`, `/products/category-list`,
`/products/category/<slug>`, `/users/<id>/{carts,posts,todos}`, `/posts/<id>/comments`,
`/carts/user/<id>`, `/todos/user/<id>`, `/comments/post/<id>`.

The data is generated from a fixed seed, so every deploy serves identical records (200
products, 100 users, 150 posts, 300 comments, 200 todos, 50 carts; every 25th product has stock
0). Writes are validated and answered like a real API but never persisted:

| Case | Status |
| --- | --- |
| Created | 201 with `Location` |
| Missing required field, malformed JSON, non-numeric id | 400 |
| Duplicate username on `/users/add` | 409 |
| Body not JSON | 415 |
| Body over `SUT_MAX_BODY_BYTES` | 413 |
| Wrong field type (e.g. negative `price`) | 422 with `details` |
| Unknown id | 404 (`<RESOURCE>_NOT_FOUND`) |

`POST /orders` with `{ "products": [{ "id": 1, "quantity": 2 }] }` needs a bearer token and
answers 201, 400, 401, 409 (`OUT_OF_STOCK`) or 422. `/auth/<resource path>` serves any resource
behind a bearer token (e.g. `/auth/products/1`).

### Auth

| Endpoint | Behaviour |
| --- | --- |
| `POST /auth/login` | `{ username, password, expiresInMins }` gives `accessToken` + `refreshToken` (also set as cookies). The 100 users carry dummyjson's first 100 demo usernames (`emilys`, `michaelw`, `sophiab`, …) with password `<username>pass`, so credential files written for dummyjson work unchanged; `emilys` is the admin. Wrong credentials: 400 `Invalid credentials`. |
| `GET /auth/me`, `POST /auth/refresh`, `POST /auth/logout` | Session. Bearer header or `accessToken` cookie. |
| `GET /admin` | 401 without a token, 403 for a non-admin, 200 for `emilys`. |
| `GET /bearer` | 401, or 200 for any bearer token (never echoed). |
| `GET /basic-auth/<u>/<p>`, `/hidden-basic-auth/<u>/<p>` | Basic auth; the hidden one answers 404 instead of 401. |
| `GET /api-key` | `x-api-key: sut-demo-key` (or `?apiKey=`): missing is 401, wrong is 403. |
| `GET /cookies`, `/cookies/set?k=v`, `/cookies/delete?k` | Cookies. |

Tokens are stateless HS256 JWTs, so nothing is held in server memory.

### jsonplaceholder shapes (`/jp`)

`/jp/posts`, `/jp/comments`, `/jp/users`, `/jp/albums`, `/jp/photos`, `/jp/todos` return bare
arrays and objects like jsonplaceholder: `?field=value` filters (`/jp/posts?userId=1`),
`POST` gives 201 with the body and `id` = total + 1, `PUT` / `PATCH` / `DELETE` answer without
saving, plus `/jp/users/<id>/{posts,todos,albums}`, `/jp/posts/<id>/comments` and
`/jp/albums/<id>/photos`. Sizes match jsonplaceholder (100 posts, 500 comments, 10 users, 200
todos) except photos: 500 instead of 5000, to keep list calls small under load. They live under
`/jp` because dummyjson uses the same paths with a wrapped shape, so a migrated script changes
its base URL from `https://jsonplaceholder.typicode.com` to `https://<host>/jp`.

### Content

`ANY /echo` (also `/anything`, `/anything/<any path>`, `/get`, `/post`, `/put`, `/patch`, `/delete`) returns the method,
query, headers (credentials replaced by scheme, length and hash), body size and SHA-256.
`GET /headers`, `GET /ip`, `POST /form` (urlencoded), `POST /upload` (multipart: size and SHA-256 per
file), `GET /bytes/<n>?seed=&gzip=1` (deterministic bytes), `GET /gzip`, `/html`, `/xml`, `/text`,
`/json`.

### Ground truth

| Endpoint | Behaviour |
| --- | --- |
| `GET /stats?run=<id>` | `requests`, `responses` ("METHOD route status" counts), `status`, `bytesIn`, `bytesOut`, `redirects`, `retryAfterSent`, `faults`, `peakConcurrent`, `authHeaders`. No run: the list of run ids. |
| `POST /reset?run=<id>` | Clears one run's counts and `/mix` position (no run: everything). |
| `GET /healthz` | Liveness. |

These meta endpoints are not counted, so polling them never changes a run's figures.
A run id is 1-128 characters; a longer one is a 400 (`BAD_KNOB`) everywhere rather than being cut
short into another run's counts. A client that disconnects before its response is complete is
counted as a `client_aborted` fault, so a client timeout still shows up in `responses` and `faults`.

## What a Load Testing run can assert

| Check | Endpoint | Expected in LT |
| --- | --- | --- |
| Exact status code | `/http/404` × N | N rows with 404; errors = N |
| Error % | `/mix?weights=200:90,500:10` | exactly 10% errors per 10-request cycle |
| Error body capture | `/http/500`, `/products/9999` | body has `code`, `message`, `requestId` |
| No accidental 429 | any endpoint under load | 0 × 429 |
| Explicit 429 / Retry-After | `/http/429?retryAfter=5` | 429 with `Retry-After: 5` |
| Non-HTTP errors | `/fault/reset`, `/fault/empty`, `/fault/hang` with a client timeout | status 0 / "Non-HTTP Error" |
| 3xx is not an error | `/http/302`, `/redirect/3` | counted as success (LT's 200-399 rule) |
| Checks are not errors | 200 with a failing check | errors unchanged |
| Auth flow | `/auth/login` then bearer calls | token extracted and reused; 401 / 403 paths |
| Waiting vs receiving | `/drip?ttfbMs=500&durationMs=1000` | TTFB ≈ 500 ms + network, receiving ≈ 1000 ms |

`examples/k6/status-deterministic.js` runs a mix whose every count is known in advance and
prints the SUT's counts in teardown. A local 10 s run (k6 1.x) matched `/stats` exactly: k6 did
not retry after `/fault/empty`. Not yet checked on a deployed run through the ingress.

## Capacity

One process on one laptop core served about 50,000 requests/s on `/products/1` (p99 4.4 ms)
and 16,000/s on a 30-item list, with no errors. Regression load peaks around 1,000 requests/s,
so a single replica with 0.5-1 CPU has ample headroom; measure on the deployed pod before
pointing the regression at it.

## Deploying

The realtime SUT ships inside the bstackdemo image at `/opt/realtime`, which is built outside
this repo. This service needs the same: copy `sut/api` to `/opt/api` in that image (or build
`sut/api/Dockerfile`), then run one replica with `command: ["node", "/opt/api/src/index.js"]`,
`strategy: Recreate` (a surge pod would split `/stats`), a `/healthz` probe, and a host such as
`api.bstackdemo.com` without force-ssl-redirect (plain-HTTP load tests should not be redirected).
