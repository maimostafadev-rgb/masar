require('dotenv').config({ path: require('path').join(__dirname, '../.env') });
const { MongoClient } = require('mongodb');
const data = require('./data/seedData.json');

async function run() {
  if (!process.env.MONGO_URI) {
    throw new Error('MONGO_URI is not set');
  }

  const client = new MongoClient(process.env.MONGO_URI);
  await client.connect();
  try {
    const db = client.db();
    const collections = Object.entries(data).filter(([, docs]) =>
      Array.isArray(docs)
    );

    for (const [name, docs] of collections) {
      // Upserts let the seed run again without deleting existing collection data.
      const operations = docs.map(({ id, ...fields }) => {
        if (id === undefined || id === null || id === '') {
          throw new Error(`Seed document in "${name}" is missing an id`);
        }

        return {
          updateOne: {
            filter: { _id: id },
            update: { $set: fields },
            upsert: true,
          },
        };
      });

      if (operations.length === 0) {
        console.log(`✅ ${name}: لا توجد بيانات`);
        continue;
      }

      const result = await db.collection(name).bulkWrite(operations);
      const unchanged = result.matchedCount - result.modifiedCount;

      console.log(
        `✅ ${name}: أُضيف ${result.upsertedCount}، تحدّث ${result.modifiedCount}، لم يتغير ${unchanged}`
      );
    }
  } finally {
    await client.close();
  }
}

run().catch((err) => {
  console.error('❌ فشل:', err.message);
  process.exitCode = 1;
});