// dummyjson-compatible resources: list / get / search / add / update / delete, with
// limit, skip, select, sortBy and order. Writes are validated and answered like a real API
// but never persisted, so every run sees the same data.

const data = require('../data');
const { readJson } = require('../body');
const { readInt, KnobError } = require('../knobs');
const authRoutes = require('./auth');

const clone = (v) => JSON.parse(JSON.stringify(v));

const listParams = (ctx, total) => {
  const limit = readInt(ctx.query, 'limit', { max: 10000 }) ?? 30;
  const skip = readInt(ctx.query, 'skip', { max: 1000000 }) ?? 0;
  const order = ctx.query.get('order') || 'asc';
  if (order !== 'asc' && order !== 'desc') throw new KnobError(`order must be asc or desc, got "${order}"`);
  const select = ctx.query.get('select');
  return { limit: limit === 0 ? total : limit, skip, order, sortBy: ctx.query.get('sortBy'), select: select ? select.split(',').map((s) => s.trim()).filter(Boolean) : null };
};

const project = (item, select) => {
  if (!select) return item;
  const out = { id: item.id };
  for (const key of select) if (key in item) out[key] = item[key];
  return out;
};

// `sample` is a record of the whole collection, so sortBy is validated even when the filter matched nothing.
const page = (ctx, key, items, sample = items[0]) => {
  const p = listParams(ctx, items.length);
  let list = items;
  if (p.sortBy) {
    if (!sample || !(p.sortBy in sample)) throw new KnobError(`sortBy "${p.sortBy}" is not a field of ${key}`);
    const dir = p.order === 'desc' ? -1 : 1;
    list = [...items].sort((a, b) => (a[p.sortBy] > b[p.sortBy] ? dir : a[p.sortBy] < b[p.sortBy] ? -dir : 0));
  }
  const slice = list.slice(p.skip, p.skip + p.limit).map((item) => project(item, p.select));
  return ctx.json(200, { [key]: slice, total: items.length, skip: p.skip, limit: slice.length });
};

const parseId = (ctx, singular) => {
  const raw = ctx.params.id;
  if (!/^\d{1,9}$/.test(raw)) {
    ctx.error(400, `Invalid ${singular} id '${raw}'`, { code: 'INVALID_ID' });
    return null;
  }
  return Number(raw);
};

// Field checks for adds and updates: wrong types are a 422 with one detail per field.
const validate = (ctx, body, schema) => {
  const details = [];
  for (const [field, type] of Object.entries(schema)) {
    if (!(field in body)) continue;
    const v = body[field];
    const ok = type === 'number' ? typeof v === 'number' && Number.isFinite(v) && v >= 0
      : type === 'string' ? typeof v === 'string' && v.length > 0 && v.length <= 1000
        : type === 'boolean' ? typeof v === 'boolean'
          : type === 'array' ? Array.isArray(v) : true;
    if (!ok) details.push({ field, message: `${field} must be ${type === 'number' ? 'a non-negative number' : `a ${type}`}` });
  }
  if (details.length) {
    ctx.error(422, 'Validation failed', { code: 'VALIDATION_FAILED', details });
    return false;
  }
  return true;
};

const collection = ({ name, singular, items, schema, required = [], searchFields, publicView = (x) => x, unique }) => {
  const view = (item) => publicView(item);
  const find = (id) => items.find((x) => x.id === id);
  const notFound = (ctx, id) => ctx.error(404, `${singular[0].toUpperCase()}${singular.slice(1)} with id '${id}' not found`, { code: `${singular.toUpperCase()}_NOT_FOUND` });

  const list = (ctx) => page(ctx, name, items.map(view));
  const get = (ctx) => {
    const id = parseId(ctx, singular);
    if (id === null) return undefined;
    const item = find(id);
    return item ? ctx.json(200, project(view(item), listParams(ctx, 0).select)) : notFound(ctx, id);
  };
  const search = (ctx) => {
    const q = (ctx.query.get('q') || '').toLowerCase();
    const hits = items.filter((x) => searchFields.some((f) => String(x[f]).toLowerCase().includes(q)));
    return page(ctx, name, hits.map(view), items.length ? view(items[0]) : undefined);
  };
  const add = async (ctx) => {
    const body = await readJson(ctx);
    const missing = required.filter((f) => body[f] === undefined);
    if (missing.length) {
      return ctx.error(400, `Missing required field(s): ${missing.join(', ')}`, { code: 'MISSING_FIELDS', details: missing.map((field) => ({ field, message: `${field} is required` })) });
    }
    if (!validate(ctx, body, schema)) return undefined;
    if (unique && body[unique] !== undefined && items.some((x) => x[unique] === body[unique])) {
      return ctx.error(409, `${singular} with ${unique} '${body[unique]}' already exists`, { code: 'CONFLICT' });
    }
    // The generated id goes last so a client-sent `id` cannot disagree with Location.
    const id = items.length + 1;
    return ctx.json(201, view({ ...body, id }), { Location: `/${name}/${id}` });
  };
  const update = async (ctx) => {
    const id = parseId(ctx, singular);
    if (id === null) return undefined;
    const body = await readJson(ctx);
    if (!validate(ctx, body, schema)) return undefined;
    const item = find(id);
    if (!item) return notFound(ctx, id);
    if ('id' in body && body.id !== id) return ctx.error(422, 'id in the body does not match the URL', { code: 'ID_MISMATCH' });
    return ctx.json(200, view({ ...clone(item), ...body, id }));
  };
  const remove = (ctx) => {
    const id = parseId(ctx, singular);
    if (id === null) return undefined;
    const item = find(id);
    return item ? ctx.json(200, { ...view(clone(item)), isDeleted: true, deletedOn: new Date().toISOString() }) : notFound(ctx, id);
  };

  return [
    { methods: ['GET'], path: `/${name}`, handler: list },
    { methods: ['GET'], path: `/${name}/search`, handler: search },
    { methods: ['POST'], path: `/${name}/add`, handler: add },
    { methods: ['GET'], path: `/${name}/:id`, handler: get },
    { methods: ['PUT', 'PATCH'], path: `/${name}/:id`, handler: update },
    { methods: ['DELETE'], path: `/${name}/:id`, handler: remove },
  ];
};

const byOwner = (key, items, field) => (ctx) => {
  const id = Number(ctx.params.id);
  if (!/^\d{1,9}$/.test(ctx.params.id)) return ctx.error(400, `Invalid id '${ctx.params.id}'`, { code: 'INVALID_ID' });
  return page(ctx, key, items.filter((x) => x[field] === id), items[0]);
};

// POST /orders: an authenticated checkout with the error paths a real one has.
const createOrder = async (ctx) => {
  const user = authRoutes.requireUser(ctx);
  if (!user) return undefined;
  const body = await readJson(ctx);
  if (!Array.isArray(body.products) || body.products.length === 0) {
    return ctx.error(400, 'products must be a non-empty array of { id, quantity }', { code: 'MISSING_FIELDS', details: [{ field: 'products', message: 'required' }] });
  }
  const details = [];
  const lines = [];
  for (const [i, line] of body.products.entries()) {
    const product = data.products.find((p) => p.id === line?.id);
    if (!product) details.push({ field: `products[${i}].id`, message: `product ${line?.id} does not exist` });
    else if (!Number.isInteger(line.quantity) || line.quantity < 1) details.push({ field: `products[${i}].quantity`, message: 'quantity must be a positive integer' });
    else lines.push({ product, quantity: line.quantity });
  }
  if (details.length) return ctx.error(422, 'Validation failed', { code: 'VALIDATION_FAILED', details });
  // Stock is checked per product across all lines, so repeating a product cannot exceed it.
  const totals = new Map();
  for (const l of lines) totals.set(l.product, (totals.get(l.product) || 0) + l.quantity);
  const short = [...totals].filter(([product, quantity]) => quantity > product.stock);
  if (short.length) {
    return ctx.error(409, 'Insufficient stock', { code: 'OUT_OF_STOCK', details: short.map(([product, quantity]) => ({ field: `product ${product.id}`, message: `requested ${quantity}, in stock ${product.stock}` })) });
  }
  const order = data.summarise(1000 + data.carts.length, user.id, lines.map((l) => data.cartLine(l.product, l.quantity)));
  return ctx.json(201, { ...order, status: 'created' }, { Location: `/orders/${order.id}` });
};

const categoryList = (ctx) => ctx.json(200, data.categories.map((c) => c.slug));
const categories = (ctx) => ctx.json(200, data.categories);
const byCategory = (ctx) => {
  const slug = ctx.params.slug;
  if (!data.categories.some((c) => c.slug === slug)) return ctx.error(404, `Category '${slug}' not found`, { code: 'CATEGORY_NOT_FOUND' });
  return page(ctx, 'products', data.products.filter((p) => p.category === slug), data.products[0]);
};

const routes = [
  { methods: ['GET'], path: '/products/categories', handler: categories },
  { methods: ['GET'], path: '/products/category-list', handler: categoryList },
  { methods: ['GET'], path: '/products/category/:slug', handler: byCategory },
  ...collection({
    name: 'products', singular: 'product', items: data.products, required: ['title'],
    schema: { title: 'string', description: 'string', category: 'string', price: 'number', stock: 'number', rating: 'number', discountPercentage: 'number', tags: 'array' },
    searchFields: ['title', 'description', 'category', 'brand'],
  }),
  ...collection({
    name: 'users', singular: 'user', items: data.users, required: ['username'], unique: 'username',
    schema: { firstName: 'string', lastName: 'string', username: 'string', email: 'string', age: 'number' },
    searchFields: ['firstName', 'lastName', 'username', 'email'], publicView: data.publicUser,
  }),
  { methods: ['GET'], path: '/users/:id/carts', handler: byOwner('carts', data.carts, 'userId') },
  { methods: ['GET'], path: '/users/:id/posts', handler: byOwner('posts', data.posts, 'userId') },
  { methods: ['GET'], path: '/users/:id/todos', handler: byOwner('todos', data.todos, 'userId') },
  ...collection({
    name: 'posts', singular: 'post', items: data.posts, required: ['title', 'userId'],
    schema: { title: 'string', body: 'string', userId: 'number', tags: 'array' }, searchFields: ['title', 'body'],
  }),
  { methods: ['GET'], path: '/posts/:id/comments', handler: byOwner('comments', data.comments, 'postId') },
  { methods: ['GET'], path: '/posts/user/:id', handler: byOwner('posts', data.posts, 'userId') },
  ...collection({
    name: 'comments', singular: 'comment', items: data.comments, required: ['body', 'postId'],
    schema: { body: 'string', postId: 'number' }, searchFields: ['body'],
  }),
  { methods: ['GET'], path: '/comments/post/:id', handler: byOwner('comments', data.comments, 'postId') },
  ...collection({
    name: 'todos', singular: 'todo', items: data.todos, required: ['todo', 'userId'],
    schema: { todo: 'string', completed: 'boolean', userId: 'number' }, searchFields: ['todo'],
  }),
  { methods: ['GET'], path: '/todos/user/:id', handler: byOwner('todos', data.todos, 'userId') },
  ...collection({
    name: 'carts', singular: 'cart', items: data.carts, required: ['userId', 'products'],
    schema: { userId: 'number', products: 'array' }, searchFields: ['id'],
  }),
  { methods: ['GET'], path: '/carts/user/:id', handler: byOwner('carts', data.carts, 'userId') },
  { methods: ['POST'], path: '/orders', handler: createOrder },
];

module.exports = { routes };
