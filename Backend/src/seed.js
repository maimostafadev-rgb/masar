// ملف الـ seed: بيدخّل بيانات الديمو (تجار/مناديب/منتجات) في MongoDB.
// حدوده: بيانات تجريبية بس، مش أداة إدارة. إعادة تشغيله آمنة لأنه مش بيكتب
// فوق الحالات التشغيلية (حالة المندوب وموقعه ووقت تحديثه وموقع استلام التاجر).
const path = require('path');
const { MongoClient } = require('mongodb');
const seedData = require('./data/seedData.json');

// مناطق التسليم الحالية في القاهرة — لازم تفضل مطابقة لـ src/utils/location.js
const CAIRO_AREAS = [
  'وسط البلد',
  'مدينة نصر',
  'مصر الجديدة',
  'شبرا',
  'حلوان',
  'المعادي',
  'التجمع الخامس',
  'عين شمس',
  'الزمالك',
  'المطرية',
];

// حدود تقريبية للقاهرة عشان نمسك غلطة تبديل [lat, lng] مكان [lng, lat]
const CAIRO_BOUNDS = { minLng: 31.0, maxLng: 31.7, minLat: 29.6, maxLat: 30.4 };

function assertSeedAllowed(env = process.env) {
  // حماية الإنتاج: الـ seed الديمو ممنوع على production إلا بموافقة صريحة،
  // عشان محدش يزرع بيانات وهمية فوق بيانات حقيقية بالغلط.
  if (env.NODE_ENV === 'production' && env.ALLOW_DEMO_SEED !== 'true') {
    throw new Error(
      'ممنوع تشغيل الـ seed الديمو على الإنتاج. ' +
        'لو ده مقصود فعلًا، عيّن ALLOW_DEMO_SEED=true صراحة. / ' +
        'Refusing to run the demo seed in production. ' +
        'Set ALLOW_DEMO_SEED=true explicitly if this is intentional.'
    );
  }
}

function validateCoordinates(ownerId, location) {
  const coordinates = location?.coordinates;
  const [lng, lat] = Array.isArray(coordinates) ? coordinates : [];
  const valid =
    Number.isFinite(lng) &&
    Number.isFinite(lat) &&
    lng >= CAIRO_BOUNDS.minLng &&
    lng <= CAIRO_BOUNDS.maxLng &&
    lat >= CAIRO_BOUNDS.minLat &&
    lat <= CAIRO_BOUNDS.maxLat;
  if (!valid) {
    throw new Error(
      `إحداثيات غير صالحة لـ ${ownerId}: لازم location.coordinates تكون [lng, lat] داخل القاهرة`
    );
  }
}

// فحص البيانات قبل لمس قاعدة البيانات: أي غلطة توقف الـ seed برسالة واضحة.
function validateSeedData(data) {
  for (const collectionName of ['merchants', 'couriers']) {
    const docs = data[collectionName];
    if (!Array.isArray(docs) || docs.length === 0) {
      throw new Error(`بيانات الـ seed ناقصة: ${collectionName} لازم تكون قائمة غير فارغة`);
    }
    const seenIds = new Set();
    for (const doc of docs) {
      if (!doc.id) throw new Error(`عنصر في ${collectionName} من غير id`);
      if (seenIds.has(doc.id)) throw new Error(`id مكرر في ${collectionName}: ${doc.id}`);
      seenIds.add(doc.id);
      if (!CAIRO_AREAS.includes(doc.area)) {
        throw new Error(`${doc.id} خارج مناطق التسليم الحالية في القاهرة: ${doc.area}`);
      }
      validateCoordinates(doc.id, doc.location);
    }
  }
  for (const merchant of data.merchants) {
    if (!Array.isArray(merchant.products) || merchant.products.length === 0) {
      throw new Error(`${merchant.id} من غير منتجات`);
    }
    for (const product of merchant.products) {
      if (!product.id || !Number.isFinite(product.price) || product.price <= 0) {
        throw new Error(`منتج غير صالح عند ${merchant.id}: ${product.id || 'بدون id'}`);
      }
    }
  }
}

// بيبني عملية upsert واحدة. القاعدة: بيانات البروفايل/الكتالوج الآمنة بتتحدث
// كل مرة ($set)، والحقول التشغيلية بتتكتب أول مرة بس ($setOnInsert) عشان
// إعادة الـ seed متبوّظش حالة شغل حقيقية (مندوب busy أو موقع اتعدل يدويًا).
function buildSeedOperation(collectionName, doc, now) {
  // status وlocationUpdatedAt بيتشالوا من البروفايل قصدًا: دول حقول تشغيلية
  // بيضبطهم الـ seed وقت الإدخال، مش بيانات ثابتة تتكتب كل مرة.
  const { id, location, status, locationUpdatedAt, ...profileFields } = doc;

  const insertOnlyFields = { location };
  if (collectionName === 'couriers') {
    // المندوب بيبدأ available وموقعه "طازج" وقت أول إدخال بس؛ بعد كده لازم
    // يبعت موقعه الحقيقي من الواجهة، والـ seed مش هيجدده ولا يغيّر حالته.
    insertOnlyFields.status = 'available';
    insertOnlyFields.locationUpdatedAt = now;
  }

  return {
    updateOne: {
      filter: { _id: id },
      update: { $set: profileFields, $setOnInsert: insertOnlyFields },
      upsert: true,
    },
  };
}

function buildSeedOperations(data, now = new Date()) {
  validateSeedData(data);
  return ['merchants', 'couriers'].map((collectionName) => ({
    collectionName,
    operations: data[collectionName].map((doc) =>
      buildSeedOperation(collectionName, doc, now)
    ),
  }));
}

async function run() {
  // تحميل .env هنا بس (مش عند الاستيراد) عشان الدوال اللي فوق تفضل قابلة
  // للاختبار من غير قاعدة بيانات ولا أسرار.
  require('dotenv').config({ path: path.join(__dirname, '../.env') });
  assertSeedAllowed();
  if (!process.env.MONGO_URI) {
    throw new Error('MONGO_URI مش متعينة في Backend/.env / MONGO_URI is not set');
  }
  if (process.env.NODE_ENV === 'production') {
    console.warn('⚠️ الـ seed الديمو شغال على production بموافقة صريحة (ALLOW_DEMO_SEED=true)');
  }

  const client = new MongoClient(process.env.MONGO_URI);
  await client.connect();
  try {
    const db = client.db();
    for (const { collectionName, operations } of buildSeedOperations(seedData)) {
      const result = await db.collection(collectionName).bulkWrite(operations);
      const unchanged = result.matchedCount - result.modifiedCount;
      console.log(
        `✅ ${collectionName}: أُضيف ${result.upsertedCount}، تحدّث ${result.modifiedCount}، لم يتغير ${unchanged}`
      );
    }
    console.log('ملحوظة: إعادة الـ seed لا تغيّر حالة المناديب ولا مواقعهم ولا وقت تحديثها.');
  } finally {
    await client.close();
  }
}

if (require.main === module) {
  run().catch((err) => {
    console.error('❌ فشل الـ seed:', err.message);
    process.exitCode = 1;
  });
}

module.exports = { CAIRO_AREAS, assertSeedAllowed, buildSeedOperations, validateSeedData };
