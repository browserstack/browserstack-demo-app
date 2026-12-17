// Deterministic dataset in dummyjson's shapes. Generated from a fixed seed at start-up, so
// every deploy serves byte-identical records: a test can assert a value, and a response size,
// without that drifting the way a public demo API's data does.

const SEED = 20261217;

// mulberry32: tiny, fast, and the same sequence on every Node version.
const rng = (seed) => () => {
  let t = (seed += 0x6d2b79f5);
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

const rand = rng(SEED);
const pick = (list) => list[Math.floor(rand() * list.length)];
const between = (min, max) => min + Math.floor(rand() * (max - min + 1));
const money = (min, max) => Math.round((min + rand() * (max - min)) * 100) / 100;
const iso = (dayOffset) => new Date(Date.UTC(2026, 0, 1) + dayOffset * 86400000).toISOString();

const CATEGORIES = ['beauty', 'fragrances', 'furniture', 'groceries', 'laptops', 'smartphones', 'tablets', 'mens-shirts', 'womens-dresses', 'sports-accessories'];
const BRANDS = ['Acme', 'Northwind', 'Globex', 'Initech', 'Umbrella', 'Stark', 'Wayne', 'Hooli', 'Vandelay', 'Soylent'];
const ADJECTIVES = ['Classic', 'Premium', 'Compact', 'Ultra', 'Eco', 'Smart', 'Pro', 'Lite', 'Deluxe', 'Essential'];
const NOUNS = ['Mascara', 'Perfume', 'Chair', 'Rice', 'Notebook', 'Phone', 'Tablet', 'Shirt', 'Dress', 'Racket'];
const WORDS = ['lorem', 'ipsum', 'dolor', 'sit', 'amet', 'load', 'test', 'request', 'metric', 'latency', 'status', 'error', 'report', 'stable', 'value'];
const sentence = (n) => {
  const w = Array.from({ length: n }, () => pick(WORDS));
  w[0] = w[0][0].toUpperCase() + w[0].slice(1);
  return `${w.join(' ')}.`;
};
const title = (s) => s.split('-').map((p) => p[0].toUpperCase() + p.slice(1)).join(' ');

const products = Array.from({ length: 200 }, (_, i) => {
  const id = i + 1;
  const category = CATEGORIES[i % CATEGORIES.length];
  const brand = pick(BRANDS);
  const stock = i % 25 === 24 ? 0 : between(1, 150);
  return {
    id,
    title: `${pick(ADJECTIVES)} ${NOUNS[i % NOUNS.length]} ${id}`,
    description: sentence(12),
    category,
    price: money(1, 2000),
    discountPercentage: money(0, 25),
    rating: money(1, 5),
    stock,
    tags: [category, pick(WORDS)],
    brand,
    sku: `${category.slice(0, 3).toUpperCase()}-${brand.slice(0, 3).toUpperCase()}-${String(id).padStart(3, '0')}`,
    weight: between(1, 10),
    dimensions: { width: money(5, 30), height: money(5, 30), depth: money(5, 30) },
    warrantyInformation: pick(['1 week warranty', '1 month warranty', '1 year warranty', 'No warranty']),
    shippingInformation: pick(['Ships in 1-2 business days', 'Ships in 3-5 business days', 'Ships overnight']),
    availabilityStatus: stock === 0 ? 'Out of Stock' : stock < 10 ? 'Low Stock' : 'In Stock',
    returnPolicy: pick(['30 days return policy', '7 days return policy', 'No return policy']),
    minimumOrderQuantity: between(1, 10),
    meta: { createdAt: iso(i), updatedAt: iso(i + 30), barcode: String(1000000000000 + id * 7919) },
    images: [`/static/products/${id}/1.png`],
    thumbnail: `/static/products/${id}/thumbnail.png`,
  };
});

// dummyjson's first 100 demo users (first name, last name, username), so the credential
// CSV / JSON files written for dummyjson log in unchanged; each password is "<username>pass".
const DEMO_USERS = [
  ['Emily', 'Johnson', 'emilys'], ['Michael', 'Williams', 'michaelw'],
  ['Sophia', 'Brown', 'sophiab'], ['James', 'Davis', 'jamesd'], ['Emma', 'Miller', 'emmaj'],
  ['Olivia', 'Wilson', 'oliviaw'], ['Alexander', 'Jones', 'alexanderj'], ['Ava', 'Taylor', 'avat'],
  ['Ethan', 'Martinez', 'ethanm'], ['Isabella', 'Anderson', 'isabellad'],
  ['Liam', 'Garcia', 'liamg'], ['Mia', 'Rodriguez', 'miar'], ['Noah', 'Hernandez', 'noahh'],
  ['Charlotte', 'Lopez', 'charlottem'], ['William', 'Gonzalez', 'williamg'],
  ['Avery', 'Perez', 'averyp'], ['Evelyn', 'Sanchez', 'evelyns'], ['Logan', 'Torres', 'logant'],
  ['Abigail', 'Rivera', 'abigailr'], ['Jackson', 'Evans', 'jacksone'],
  ['Madison', 'Collins', 'madisonc'], ['Elijah', 'Stewart', 'elijahs'],
  ['Chloe', 'Morales', 'chloem'], ['Mateo', 'Nguyen', 'mateon'], ['Harper', 'Kelly', 'harpere'],
  ['Evelyn', 'Gonzalez', 'evelyng'], ['Daniel', 'Cook', 'danielc'], ['Lily', 'Lee', 'lilyb'],
  ['Henry', 'Hill', 'henryh'], ['Addison', 'Wright', 'addisonw'], ['Gabriel', 'Adams', 'gabriela'],
  ['Natalie', 'Harris', 'natalieh'], ['Carter', 'Baker', 'carterb'],
  ['Sofia', 'Mitchell', 'sofiam'], ['Jack', 'Ward', 'jackw'], ['Harper', 'Turner', 'harpert'],
  ['Mason', 'Parker', 'masonp'], ['Aria', 'Roberts', 'ariar'], ['Lucas', 'Gray', 'lucasg'],
  ['Ella', 'Adams', 'ellaa'], ['Evan', 'Reed', 'evanr'], ['Avery', 'Carter', 'averyc'],
  ['Benjamin', 'Foster', 'benjaminf'], ['Scarlett', 'Wright', 'scarlettw'],
  ['Lincoln', 'Kelly', 'lincolnk'], ['Hannah', 'Robinson', 'hannahr'],
  ['Nicholas', 'Bailey', 'nicholasb'], ['Luna', 'Russell', 'lunar'], ['Jacob', 'Cooper', 'jacobc'],
  ['Stella', 'Hughes', 'stellah'], ['Eli', 'Bennett', 'elib'], ['Grace', 'Perry', 'gracep'],
  ['Lucas', 'Gordon', 'lucasgx'], ['Ava', 'Harrison', 'avah'], ['Owen', 'Fisher', 'owenf'],
  ['Samantha', 'Howard', 'samanthah'], ['Nathan', 'Dixon', 'nathand'],
  ['Bella', 'Grant', 'bellag'], ['Ethan', 'Fletcher', 'ethanf'],
  ['Lillian', 'Simmons', 'lillians'], ['Mason', 'Pearson', 'masonpx'],
  ['Leah', 'Henderson', 'leahh'], ['Logan', 'Lawson', 'loganl'], ['Avery', 'Barnes', 'averyb'],
  ['Caleb', 'Perkins', 'calebp'], ['Aria', 'Ferguson', 'ariaf'], ['Gabriel', 'Hayes', 'gabrielh'],
  ['Layla', 'Sullivan', 'laylas'], ['Christopher', 'West', 'christopherw'],
  ['Zoe', 'Nicholson', 'zoen'], ['Nolan', 'Bryant', 'nolanb'],
  ['Victoria', 'McDonald', 'victoriam'], ['Max', 'Russell', 'maxr'],
  ['Penelope', 'Harper', 'penelopeh'], ['Ryan', 'Graham', 'ryang'],
  ['Madeline', 'Simpson', 'madelines'], ['Jonathan', 'Pierce', 'jonathanp'],
  ['Eleanor', 'Tyler', 'eleanort'], ['Isaac', 'Lawrence', 'isaacl'],
  ['Hazel', 'Gardner', 'hazelg'], ['Austin', 'Hudson', 'austinh'],
  ['Lillian', 'Bishop', 'lillianb'], ['Dylan', 'Wells', 'dylanw'],
  ['Aaliyah', 'Hanson', 'aaliyahh'], ['Cameron', 'Burke', 'cameronb'], ['Nora', 'Mills', 'noram'],
  ['Hunter', 'Gordon', 'hunterg'], ['Aubrey', 'Wagner', 'aubreyw'],
  ['Brayden', 'Fleming', 'braydenf'], ['Scarlett', 'Bowman', 'scarlettb'],
  ['Levi', 'Hicks', 'levih'], ['Autumn', 'Gomez', 'autumng'], ['Julian', 'Newton', 'juliann'],
  ['Ruby', 'Andrews', 'rubya'], ['Miles', 'Stevenson', 'miless'], ['Aurora', 'Lawson', 'auroral'],
  ['Oscar', 'Powers', 'oscarp'], ['Clara', 'Berry', 'clarab'], ['Gavin', 'Stanley', 'gavins'],
  ['Lila', 'Hudson', 'lilah'],
];

const users = DEMO_USERS.map(([firstName, lastName, username], i) => {
  const id = i + 1;
  return {
    id,
    firstName,
    lastName,
    age: between(18, 70),
    gender: i % 2 ? 'male' : 'female',
    email: `${username}@example.test`,
    phone: `+1 555-${String(1000 + id).slice(-4)}`,
    username,
    password: `${username}pass`,
    birthDate: `19${between(55, 99)}-${between(1, 12)}-${between(1, 28)}`,
    image: `/static/users/${id}.png`,
    address: { address: `${between(1, 999)} Main Street`, city: pick(['Phoenix', 'Austin', 'Denver', 'Boston']), postalCode: String(between(10000, 99999)), country: 'United States' },
    company: { department: pick(['Engineering', 'Sales', 'Support', 'Marketing']), name: `${pick(BRANDS)} Inc`, title: pick(['Engineer', 'Manager', 'Analyst']) },
    role: id === 1 ? 'admin' : id <= 5 ? 'moderator' : 'user',
  };
});

const posts = Array.from({ length: 150 }, (_, i) => ({
  id: i + 1,
  title: sentence(6).slice(0, -1),
  body: `${sentence(14)} ${sentence(10)}`,
  tags: [pick(WORDS), pick(WORDS)],
  reactions: { likes: between(0, 2000), dislikes: between(0, 200) },
  views: between(0, 5000),
  userId: (i % users.length) + 1,
}));

const comments = Array.from({ length: 300 }, (_, i) => ({
  id: i + 1,
  body: sentence(8),
  postId: (i % posts.length) + 1,
  likes: between(0, 20),
  user: { id: ((i * 3) % users.length) + 1, username: users[(i * 3) % users.length].username, fullName: `${users[(i * 3) % users.length].firstName} ${users[(i * 3) % users.length].lastName}` },
}));

const todos = Array.from({ length: 200 }, (_, i) => ({
  id: i + 1,
  todo: sentence(5).slice(0, -1),
  completed: i % 3 === 0,
  userId: (i % users.length) + 1,
}));

const cartLine = (product, quantity) => {
  const total = Math.round(product.price * quantity * 100) / 100;
  return {
    id: product.id,
    title: product.title,
    price: product.price,
    quantity,
    total,
    discountPercentage: product.discountPercentage,
    discountedTotal: Math.round(total * (1 - product.discountPercentage / 100) * 100) / 100,
    thumbnail: product.thumbnail,
  };
};

const summarise = (id, userId, lines) => ({
  id,
  products: lines,
  total: Math.round(lines.reduce((s, l) => s + l.total, 0) * 100) / 100,
  discountedTotal: Math.round(lines.reduce((s, l) => s + l.discountedTotal, 0) * 100) / 100,
  userId,
  totalProducts: lines.length,
  totalQuantity: lines.reduce((s, l) => s + l.quantity, 0),
});

const carts = Array.from({ length: 50 }, (_, i) => {
  const lines = Array.from({ length: between(1, 5) }, () => cartLine(products[between(0, products.length - 1)], between(1, 5)));
  return summarise(i + 1, (i % users.length) + 1, lines);
});

const categories = CATEGORIES.map((slug) => ({ slug, name: title(slug), url: `/products/category/${slug}` }));

// Users without the password field: what the API returns for a user.
const publicUser = ({ password, ...rest }) => rest;

module.exports = { products, users, posts, comments, todos, carts, categories, cartLine, summarise, publicUser };
