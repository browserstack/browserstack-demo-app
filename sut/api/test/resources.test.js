const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const { start, request, json, stats } = require('./helpers');

let sut;
before(async () => { sut = await start(); });
after(async () => { await sut.close(); });
beforeEach(() => stats.reset());

const call = (path, opts) => request(sut.port, path, opts);

const login = async (username = 'emilys', password = 'emilyspass') =>
  (await call('/auth/login', { method: 'POST', ...json({ username, password }) })).json;

test('products list, paging, select, sort and search use dummyjson shapes', async () => {
  const list = await call('/products?limit=5&skip=10');
  assert.equal(list.status, 200);
  assert.equal(list.json.total, 200);
  assert.equal(list.json.skip, 10);
  assert.equal(list.json.limit, 5);
  assert.deepEqual(list.json.products.map((p) => p.id), [11, 12, 13, 14, 15]);
  const one = await call('/products/1');
  for (const key of ['id', 'title', 'description', 'category', 'price', 'discountPercentage', 'rating', 'stock', 'tags', 'brand', 'sku', 'images', 'thumbnail']) {
    assert.ok(key in one.json, `product has ${key}`);
  }
  assert.deepEqual(Object.keys((await call('/products/2?select=title,price')).json), ['id', 'title', 'price']);
  const sorted = (await call('/products?sortBy=price&order=desc&limit=3')).json.products;
  assert.ok(sorted[0].price >= sorted[1].price && sorted[1].price >= sorted[2].price);
  const search = await call('/products/search?q=phone');
  assert.ok(search.json.total > 0);
  assert.ok(search.json.products.every((p) => /phone/i.test(`${p.title} ${p.description} ${p.category} ${p.brand}`)));
  assert.equal((await call('/products?order=up')).status, 400);
});

test('the dataset is identical on every start (fixed seed)', async () => {
  const body = (await call('/products?limit=0')).body;
  const hash = crypto.createHash('sha256').update(body).digest('hex');
  delete require.cache[require.resolve('../src/data')];
  const again = require('../src/data');
  const fresh = JSON.stringify({ products: again.products, total: 200, skip: 0, limit: 200 });
  assert.equal(crypto.createHash('sha256').update(fresh).digest('hex'), hash);
});

test('categories and category filter', async () => {
  const cats = await call('/products/categories');
  assert.equal(cats.json.length, 10);
  assert.deepEqual(Object.keys(cats.json[0]), ['slug', 'name', 'url']);
  const beauty = await call('/products/category/beauty?limit=0');
  assert.equal(beauty.json.total, 20);
  assert.ok(beauty.json.products.every((p) => p.category === 'beauty'));
  assert.equal((await call('/products/category/nope')).status, 404);
});

test('not found and invalid ids', async () => {
  const nf = await call('/products/9999');
  assert.equal(nf.status, 404);
  assert.equal(nf.json.message, "Product with id '9999' not found");
  assert.equal(nf.json.code, 'PRODUCT_NOT_FOUND');
  assert.equal((await call('/users/0')).status, 404);
  assert.equal((await call('/products/abc')).status, 400);
});

test('add / update / delete answer like a real API but never change the data', async () => {
  const add = await call('/products/add', { method: 'POST', ...json({ title: 'New thing', price: 10 }) });
  assert.equal(add.status, 201);
  assert.equal(add.json.id, 201);
  assert.equal(add.headers.location, '/products/201');
  assert.equal((await call('/products/201')).status, 404);
  const put = await call('/products/1', { method: 'PUT', ...json({ title: 'Renamed' }) });
  assert.equal(put.json.title, 'Renamed');
  assert.notEqual((await call('/products/1')).json.title, 'Renamed');
  const del = await call('/products/1', { method: 'DELETE' });
  assert.equal(del.json.isDeleted, true);
  assert.equal((await call('/products/1')).status, 200);
});

test('write validation: 400 missing/malformed, 409 conflict, 415 media type, 413 too large, 422 types', async () => {
  const missing = await call('/products/add', { method: 'POST', ...json({ price: 1 }) });
  assert.equal(missing.status, 400);
  assert.equal(missing.json.details[0].field, 'title');
  const malformed = await call('/products/add', { method: 'POST', body: '{"title":', headers: { 'content-type': 'application/json' } });
  assert.equal(malformed.status, 400);
  assert.equal(malformed.json.code, 'MALFORMED_JSON');
  const conflict = await call('/users/add', { method: 'POST', ...json({ username: 'emilys' }) });
  assert.equal(conflict.status, 409);
  const media = await call('/products/add', { method: 'POST', body: 'title=x', headers: { 'content-type': 'text/plain' } });
  assert.equal(media.status, 415);
  const invalid = await call('/products/add', { method: 'POST', ...json({ title: 'x', price: -5, stock: 'many' }) });
  assert.equal(invalid.status, 422);
  assert.deepEqual(invalid.json.details.map((d) => d.field), ['price', 'stock']);
  const big = await call('/echo', { method: 'POST', body: 'x', headers: { 'content-length': String(64 * 1024 * 1024), 'content-type': 'text/plain' } });
  assert.equal(big.status, 413);
});

test('users never expose passwords; nested resources filter by owner', async () => {
  const user = await call('/users/1');
  assert.equal(user.json.username, 'emilys');
  assert.equal('password' in user.json, false);
  assert.ok((await call('/users?limit=0')).json.users.every((u) => !('password' in u)));
  const carts = await call('/users/1/carts');
  assert.ok(carts.json.carts.every((c) => c.userId === 1));
  const comments = await call('/posts/1/comments');
  assert.ok(comments.json.total > 0);
  assert.ok(comments.json.comments.every((c) => c.postId === 1));
});

test('login, me, refresh and the token / cookie flows', async () => {
  const bad = await call('/auth/login', { method: 'POST', ...json({ username: 'emilys', password: 'wrong' }) });
  assert.equal(bad.status, 400);
  assert.equal(bad.json.message, 'Invalid credentials');
  const res = await call('/auth/login', { method: 'POST', ...json({ username: 'emilys', password: 'emilyspass', expiresInMins: 30 }) });
  assert.equal(res.status, 200);
  assert.ok(res.json.accessToken && res.json.refreshToken);
  assert.ok(res.headers['set-cookie'].some((c) => c.startsWith('accessToken=')));
  const me = await call('/auth/me', { headers: { authorization: `Bearer ${res.json.accessToken}` } });
  assert.equal(me.json.username, 'emilys');
  const viaCookie = await call('/auth/me', { headers: { cookie: `accessToken=${res.json.accessToken}` } });
  assert.equal(viaCookie.status, 200);
  assert.equal((await call('/auth/me')).status, 401);
  assert.equal((await call('/auth/me', { headers: { authorization: 'Bearer nope' } })).json.code, 'TOKEN_INVALID');
  const refreshed = await call('/auth/refresh', { method: 'POST', ...json({ refreshToken: res.json.refreshToken }) });
  assert.equal(refreshed.status, 200);
  assert.ok(refreshed.json.accessToken);
  assert.equal((await call('/auth/refresh', { method: 'POST', ...json({ refreshToken: res.json.accessToken }) })).status, 403);
  assert.equal((await login('michaelw', 'michaelwpass')).username, 'michaelw');
});

test('401 vs 403: /admin and /auth/<resource>', async () => {
  assert.equal((await call('/admin')).status, 401);
  const user = await login('michaelw', 'michaelwpass');
  assert.equal((await call('/admin', { headers: { authorization: `Bearer ${user.accessToken}` } })).status, 403);
  const admin = await login();
  assert.equal((await call('/admin', { headers: { authorization: `Bearer ${admin.accessToken}` } })).status, 200);
  assert.equal((await call('/auth/products/1')).status, 401);
  const ok = await call('/auth/products/1?run=au', { headers: { authorization: `Bearer ${admin.accessToken}` } });
  assert.equal(ok.json.id, 1);
  assert.equal(stats.snapshot('au').responses['GET /auth/products/:id 200'], 1);
});

test('POST /orders: 201, 401, 400, 422 and 409 out of stock', async () => {
  const { accessToken } = await login();
  const auth = { authorization: `Bearer ${accessToken}`, 'content-type': 'application/json' };
  const ok = await call('/orders', { method: 'POST', headers: auth, body: { products: [{ id: 1, quantity: 1 }] } });
  assert.equal(ok.status, 201);
  assert.equal(ok.json.totalQuantity, 1);
  assert.equal((await call('/orders', { method: 'POST', ...json({ products: [{ id: 1, quantity: 1 }] }) })).status, 401);
  assert.equal((await call('/orders', { method: 'POST', headers: auth, body: {} })).status, 400);
  assert.equal((await call('/orders', { method: 'POST', headers: auth, body: { products: [{ id: 99999, quantity: 1 }] } })).status, 422);
  const stock = await call('/orders', { method: 'POST', headers: auth, body: { products: [{ id: 25, quantity: 1 }] } });
  assert.equal(stock.status, 409);
  assert.equal(stock.json.code, 'OUT_OF_STOCK');
});

test('bearer, basic, API key and cookies', async () => {
  assert.equal((await call('/bearer')).status, 401);
  const b = await call('/bearer', { headers: { authorization: 'Bearer secret-token' } });
  assert.equal(b.status, 200);
  assert.equal(JSON.stringify(b.json).includes('secret-token'), false, 'the token is never echoed');
  const basic = `Basic ${Buffer.from('user:pass').toString('base64')}`;
  assert.equal((await call('/basic-auth/user/pass', { headers: { authorization: basic } })).status, 200);
  const no = await call('/basic-auth/user/pass');
  assert.equal(no.status, 401);
  assert.match(no.headers['www-authenticate'], /^Basic/);
  assert.equal((await call('/hidden-basic-auth/user/pass')).status, 404);
  assert.equal((await call('/api-key')).status, 401);
  assert.equal((await call('/api-key', { headers: { 'x-api-key': 'wrong' } })).status, 403);
  assert.equal((await call('/api-key', { headers: { 'x-api-key': 'sut-demo-key' } })).status, 200);
  const set = await call('/cookies/set?flavour=choc');
  assert.equal(set.status, 302);
  assert.ok(set.headers['set-cookie'][0].startsWith('flavour=choc'));
  assert.deepEqual((await call('/cookies', { headers: { cookie: 'a=1; b=2' } })).json.cookies, { a: '1', b: '2' });
});

test('echo, headers masking, form, multipart upload, bytes and content types', async () => {
  const e = await call('/echo?x=1&run=ec', { method: 'POST', ...json({ hello: 'world' }) });
  assert.equal(e.json.method, 'POST');
  assert.deepEqual(e.json.json, { hello: 'world' });
  assert.equal(e.json.bodyBytes, 17);
  assert.equal(stats.snapshot('ec').bytesIn, 17);
  const h = await call('/headers', { headers: { authorization: 'Bearer abc', cookie: 's=1' } });
  assert.equal(h.json.headers.authorization.scheme, 'Bearer');
  assert.equal(JSON.stringify(h.json).includes('abc'), false);
  const f = await call('/form', { method: 'POST', body: 'a=1&b=two', headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  assert.deepEqual(f.json.form, { a: '1', b: 'two' });
  const boundary = 'XyZ';
  const file = Buffer.from('file-content-123');
  const mp = Buffer.concat([
    Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="note"\r\n\r\nhi\r\n`),
    Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="a.txt"\r\nContent-Type: text/plain\r\n\r\n`),
    file,
    Buffer.from(`\r\n--${boundary}--\r\n`),
  ]);
  const up = await call('/upload', { method: 'POST', body: mp, headers: { 'content-type': `multipart/form-data; boundary=${boundary}` } });
  assert.equal(up.status, 201);
  assert.equal(up.json.files[0].size, file.length);
  assert.equal(up.json.files[0].sha256, crypto.createHash('sha256').update(file).digest('hex'));
  assert.deepEqual(up.json.fields, { note: 'hi' });
  const bytes = await call('/bytes/1000?seed=s');
  assert.equal(bytes.body.length, 1000);
  assert.deepEqual((await call('/bytes/1000?seed=s')).body, bytes.body);
  const gz = await call('/bytes/1000?gzip=1', { headers: { 'accept-encoding': 'gzip' } });
  assert.equal(gz.headers['content-encoding'], 'gzip');
  assert.match((await call('/xml')).headers['content-type'], /application\/xml/);
  assert.match((await call('/html')).text, /<h1 id="title">/);
});

test('/jp serves jsonplaceholder shapes: bare arrays, field filters and fake writes', async () => {
  const posts = await call('/jp/posts');
  assert.ok(Array.isArray(posts.json));
  assert.equal(posts.json.length, 100);
  assert.equal((await call('/jp/posts/1')).json.id, 1);
  const byUser = (await call('/jp/posts?userId=1')).json;
  assert.equal(byUser.length, 10);
  assert.ok(byUser.every((p) => p.userId === 1));
  assert.deepEqual((await call('/jp/users/1/posts')).json, byUser);
  assert.equal((await call('/jp/comments?postId=1')).json.length, 5);
  const created = await call('/jp/posts', { method: 'POST', ...json({ title: 'k6 test', body: 'b', userId: 1 }) });
  assert.equal(created.status, 201);
  assert.equal(created.json.id, 101);
  assert.equal(created.json.title, 'k6 test');
  assert.equal((await call('/jp/posts/1', { method: 'PUT', ...json({ title: 'updated title' }) })).json.title, 'updated title');
  assert.equal((await call('/jp/posts/1', { method: 'PATCH', ...json({ title: 'p' }) })).json.body, posts.json[0].body);
  assert.deepEqual((await call('/jp/posts/1', { method: 'DELETE' })).json, {});
  assert.equal((await call('/jp/posts/999')).status, 404);
  assert.equal((await call('/jp/photos')).json.length, 500);
});

test('httpbin extras: /anything/<path> echoes the full path, /ip reports the client', async () => {
  const any = await call('/anything/bind/7/sku-1/red?x=1');
  assert.equal(any.json.path, '/anything/bind/7/sku-1/red');
  assert.deepEqual(any.json.args, { x: '1' });
  assert.equal((await call('/ip', { headers: { 'x-forwarded-for': '203.0.113.9, 10.0.0.1' } })).json.origin, '203.0.113.9');
});

test('sortBy on an empty result is an empty 200 page; unknown fields are still a 400', async () => {
  const empty = await call('/products/search?q=NO_MATCH_987654&sortBy=price');
  assert.equal(empty.status, 200);
  assert.deepEqual(empty.json.products, []);
  assert.equal(empty.json.total, 0);
  assert.equal((await call('/products/search?q=NO_MATCH_987654&sortBy=nope')).status, 400);
  assert.equal((await call('/users/99999/carts?sortBy=id')).status, 200);
  assert.equal((await call('/users/99999/carts?sortBy=nope')).status, 400);
});

test('POST /add: a client-sent id never disagrees with Location', async () => {
  const add = await call('/products/add', { method: 'POST', ...json({ title: 'x', id: 1 }) });
  assert.equal(add.status, 201);
  assert.equal(add.headers.location, `/products/${add.json.id}`);
  assert.notEqual(add.json.id, 1);
});

test('POST /orders checks stock against the total quantity per product', async () => {
  const { accessToken } = await login();
  const auth = { authorization: `Bearer ${accessToken}`, 'content-type': 'application/json' };
  const { stock } = (await call('/products/1')).json;
  assert.ok(stock >= 1);
  const over = await call('/orders', { method: 'POST', headers: auth, body: { products: [{ id: 1, quantity: stock }, { id: 1, quantity: 1 }] } });
  assert.equal(over.status, 409);
  assert.equal(over.json.code, 'OUT_OF_STOCK');
  assert.equal(over.json.details[0].message, `requested ${stock + 1}, in stock ${stock}`);
  const split = [{ id: 1, quantity: stock - Math.floor(stock / 2) }, { id: 1, quantity: Math.floor(stock / 2) }].filter((l) => l.quantity > 0);
  assert.equal((await call('/orders', { method: 'POST', headers: auth, body: { products: split } })).status, 201);
});

test('multipart: boundary-like bytes stay in the file; name is not read out of filename', async () => {
  const boundary = 'bnd';
  const file = Buffer.from('hello--bndworld');
  const mp = Buffer.concat([
    Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; filename="a.txt"; name="file"\r\nContent-Type: text/plain\r\n\r\n`),
    file,
    Buffer.from(`\r\n--${boundary}--\r\n`),
  ]);
  const up = await call('/upload', { method: 'POST', body: mp, headers: { 'content-type': `multipart/form-data; boundary=${boundary}` } });
  assert.equal(up.status, 201);
  assert.equal(up.json.files[0].field, 'file');
  assert.equal(up.json.files[0].size, file.length);
  assert.equal(up.json.files[0].sha256, crypto.createHash('sha256').update(file).digest('hex'));
});

test('/bytes?gzip=1 honours gzip;q=0 in Accept-Encoding', async () => {
  assert.equal((await call('/bytes/32?gzip=1', { headers: { 'accept-encoding': 'gzip;q=0' } })).headers['content-encoding'], undefined);
  assert.equal((await call('/bytes/32?gzip=1', { headers: { 'accept-encoding': 'br, gzip;q=1' } })).headers['content-encoding'], 'gzip');
  assert.equal((await call('/bytes/32?gzip=1', { headers: { 'accept-encoding': 'identity' } })).headers['content-encoding'], undefined);
  // An explicit gzip;q=0 wins over the wildcard.
  assert.equal((await call('/bytes/32?gzip=1', { headers: { 'accept-encoding': 'gzip;q=0, *;q=1' } })).headers['content-encoding'], undefined);
  assert.equal((await call('/bytes/32?gzip=1', { headers: { 'accept-encoding': '*' } })).headers['content-encoding'], 'gzip');
});
