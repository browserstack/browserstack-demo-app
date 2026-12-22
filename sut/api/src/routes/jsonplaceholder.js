// jsonplaceholder-compatible resources under /jp: bare arrays and objects, ?field=value
// filters, and fake writes (POST 201 echoing the body with id total+1). Kept under a prefix
// because dummyjson uses the same paths (/posts, /users) with a wrapped shape; a migrated
// script swaps its base URL to https://<host>/jp.

const { readJson } = require('../body');

const WORDS = ['sunt', 'aut', 'facere', 'repellat', 'provident', 'occaecati', 'excepturi', 'optio', 'reprehenderit', 'qui', 'est', 'esse'];
const words = (seed, n) => Array.from({ length: n }, (_, i) => WORDS[(seed * 7 + i * 3) % WORDS.length]).join(' ');

const users = Array.from({ length: 10 }, (_, i) => ({
  id: i + 1,
  name: `User ${i + 1}`,
  username: `user${i + 1}`,
  email: `user${i + 1}@example.test`,
  address: { street: `${i + 1} Main St`, city: 'Gwenborough', zipcode: `9299${i}` },
  phone: `1-770-736-80${String(i).padStart(2, '0')}`,
  website: `user${i + 1}.example.test`,
  company: { name: `Company ${i + 1}` },
}));
// 10 per user / post / album, as on jsonplaceholder.
const posts = Array.from({ length: 100 }, (_, i) => ({ userId: Math.floor(i / 10) + 1, id: i + 1, title: words(i, 5), body: words(i + 1, 20) }));
const comments = Array.from({ length: 500 }, (_, i) => ({ postId: Math.floor(i / 5) + 1, id: i + 1, name: words(i, 4), email: `c${i + 1}@example.test`, body: words(i + 2, 15) }));
const albums = Array.from({ length: 100 }, (_, i) => ({ userId: Math.floor(i / 10) + 1, id: i + 1, title: words(i, 3) }));
// 500 photos instead of jsonplaceholder's 5000, so one list call stays ~100 KB under load.
const photos = Array.from({ length: 500 }, (_, i) => ({ albumId: Math.floor(i / 5) + 1, id: i + 1, title: words(i, 4), url: `/static/photos/${i + 1}.png`, thumbnailUrl: `/static/photos/${i + 1}-t.png` }));
const todos = Array.from({ length: 200 }, (_, i) => ({ userId: Math.floor(i / 20) + 1, id: i + 1, title: words(i, 4), completed: i % 3 === 0 }));

const COLLECTIONS = { users, posts, comments, albums, photos, todos };
const RESERVED = new Set(['run', 'delayMs', 'status', 'retryAfter', 'format']);

// jsonplaceholder filters on any field: ?userId=1&id=3.
const filter = (items, query) => {
  const filters = [...query].filter(([k]) => !RESERVED.has(k));
  return filters.length ? items.filter((item) => filters.every(([k, v]) => String(item[k]) === v)) : items;
};

const routesFor = (name, items) => {
  const notFound = (ctx) => ctx.error(404, `${name} ${ctx.params.id} not found`);
  const find = (ctx) => items.find((x) => String(x.id) === ctx.params.id);
  return [
    { methods: ['GET'], path: `/jp/${name}`, handler: (ctx) => ctx.json(200, filter(items, ctx.query)) },
    { methods: ['POST'], path: `/jp/${name}`, handler: async (ctx) => ctx.json(201, { ...(await readJson(ctx)), id: items.length + 1 }) },
    { methods: ['GET'], path: `/jp/${name}/:id`, handler: (ctx) => { const item = find(ctx); return item ? ctx.json(200, item) : notFound(ctx); } },
    { methods: ['PUT'], path: `/jp/${name}/:id`, handler: async (ctx) => { const body = await readJson(ctx); return find(ctx) ? ctx.json(200, { ...body, id: Number(ctx.params.id) }) : notFound(ctx); } },
    { methods: ['PATCH'], path: `/jp/${name}/:id`, handler: async (ctx) => { const body = await readJson(ctx); const item = find(ctx); return item ? ctx.json(200, { ...item, ...body, id: item.id }) : notFound(ctx); } },
    { methods: ['DELETE'], path: `/jp/${name}/:id`, handler: (ctx) => ctx.json(200, {}) },
  ];
};

const nested = (parent, child, key) => ({
  methods: ['GET'],
  path: `/jp/${parent}/:id/${child}`,
  handler: (ctx) => ctx.json(200, filter(COLLECTIONS[child].filter((x) => String(x[key]) === ctx.params.id), ctx.query)),
});

const routes = [
  nested('users', 'posts', 'userId'),
  nested('users', 'todos', 'userId'),
  nested('users', 'albums', 'userId'),
  nested('posts', 'comments', 'postId'),
  nested('albums', 'photos', 'albumId'),
  ...Object.entries(COLLECTIONS).flatMap(([name, items]) => routesFor(name, items)),
];

module.exports = { routes };
