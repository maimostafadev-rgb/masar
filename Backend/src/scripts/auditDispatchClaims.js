require('dotenv').config({ path: require('path').join(__dirname, '../../.env') });
const { MongoClient, ObjectId } = require('mongodb');

function orderIdFilter(value) {
  const filters = [{ _id: value }];
  if (ObjectId.isValid(value) && String(new ObjectId(value)) === String(value)) {
    filters.push({ _id: new ObjectId(value) });
  }
  return filters.length === 1 ? filters[0] : { $or: filters };
}

async function run() {
  if (!process.env.MONGO_URI) {
    throw new Error('MONGO_URI is not set');
  }

  // This report is read-only so legacy claims stay available for manual review.
  const client = new MongoClient(process.env.MONGO_URI, {
    serverSelectionTimeoutMS: 10000,
  });
  try {
    await client.connect();
    const db = client.db();
    const claims = await db.collection('couriers')
      .find({ 'dispatchClaim.claimId': { $exists: true } })
      .toArray();

    for (const courier of claims) {
      const claim = courier.dispatchClaim;
      const order = await db.collection('orders').findOne(orderIdFilter(claim.orderId));
      let classification = 'unresolved';
      if (!order) {
        classification = 'referenced-order-missing';
      } else if (String(order.assignedCourierId) === String(courier._id)
        && ['assigned', 'accepted', 'picked_up', 'on_the_way'].includes(order.status)
        && courier.status === 'busy'
        && String(courier.activeOrderId) === String(claim.orderId)) {
        classification = 'assignment-present-claim-remains';
      } else if (order.status === 'searching_courier'
        && !order.assignedCourierId
        && courier.status === 'busy'
        && String(courier.activeOrderId) === String(claim.orderId)) {
        classification = 'unresolved-reservation-without-order-assignment';
      } else {
        classification = 'order-courier-mismatch';
      }

      console.log(JSON.stringify({
        courierId: String(courier._id),
        orderId: String(claim.orderId),
        claimId: String(claim.claimId),
        classification,
      }));
    }

    if (!claims.length) console.log('No dispatch claims found.');
  } finally {
    await client.close();
  }
}

run().catch((error) => {
  console.error('Dispatch claim audit failed:', {
    errorName: error.name,
    errorCode: error.code,
  });
  process.exitCode = 1;
});
