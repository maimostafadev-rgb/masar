// إثبات التسليم: كود العميل وصورة الإثبات شرطان قبل delivered وقيد الكاش.
// الصورة تُخزن في GridFS عبر native driver، لا Base64 داخل مستند الطلب.
const crypto = require('crypto');
const { GridFSBucket, ObjectId } = require('mongodb');
const { getDB, getClient } = require('../config/database');
const { getConfig } = require('../config/env');
const { HttpError } = require('../utils/httpError');
const { STATUS } = require('../utils/orderState');

const ALLOWED_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);

function detectImageType(buffer) {
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return 'image/jpeg';
  }
  if (buffer.length >= 8
    && buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    return 'image/png';
  }
  if (buffer.length >= 12
    && buffer.subarray(0, 4).toString('ascii') === 'RIFF'
    && buffer.subarray(8, 12).toString('ascii') === 'WEBP') {
    return 'image/webp';
  }
  return null;
}

function decodePhoto(photo) {
  if (!photo || typeof photo !== 'object') {
    throw new HttpError(400, 'Delivery photo is required');
  }
  if (!ALLOWED_TYPES.has(photo.contentType)) {
    throw new HttpError(400, 'Delivery photo must be JPEG, PNG, or WebP');
  }
  if (typeof photo.dataBase64 !== 'string' || !photo.dataBase64) {
    throw new HttpError(400, 'Delivery photo data is required');
  }
  const buffer = Buffer.from(photo.dataBase64, 'base64');
  if (!buffer.length) throw new HttpError(400, 'Delivery photo is empty');
  if (buffer.length > getConfig().deliveryProofMaxBytes) {
    throw new HttpError(413, 'Delivery photo is too large');
  }
  // لا نثق في contentType المرسل وحده؛ بصمة الملف الفعلية يجب أن تطابقه.
  if (detectImageType(buffer) !== photo.contentType) {
    throw new HttpError(400, 'Delivery photo content does not match its type');
  }
  return buffer;
}

async function storeProofPhoto(order, buffer, contentType, db = getDB()) {
  const client = getClient();
  const database = client ? client.db(db.databaseName) : db;
  const bucket = new GridFSBucket(database, { bucketName: 'deliveryProofs' });
  const fileId = new ObjectId();
  await new Promise((resolve, reject) => {
    const stream = bucket.openUploadStreamWithId(fileId, `order-${order.orderNumber || order._id}`, {
      contentType,
      metadata: { orderId: String(order._id), courierId: String(order.assignedCourierId) },
    });
    stream.on('error', reject);
    stream.on('finish', resolve);
    stream.end(buffer);
  });
  return fileId;
}

async function verifyDeliveryCode(order, code, db = getDB()) {
  const maxAttempts = getConfig().deliveryCodeMaxAttempts;
  if (!/^\d{6}$/.test(String(code || ''))) {
    throw new HttpError(400, 'Delivery code must be 6 digits');
  }
  if (!order.deliveryCodeHash) {
    throw new HttpError(409, 'Delivery code is not configured for this order');
  }
  if ((order.deliveryCodeAttempts || 0) >= maxAttempts) {
    throw new HttpError(429, 'Delivery code attempts exceeded; contact operations');
  }
  const actual = Buffer.from(
    crypto.createHash('sha256').update(String(code)).digest('hex')
  );
  const expected = Buffer.from(order.deliveryCodeHash);
  const valid = actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
  if (!valid) {
    await db.collection('orders').updateOne(
      { _id: order._id },
      { $inc: { deliveryCodeAttempts: 1 }, $set: { updatedAt: new Date() } }
    );
    throw new HttpError(400, 'Invalid delivery code');
  }
}

async function deliverOrder(orderId, courierId, { code, photo } = {}, db = getDB(), dependencies = {}) {
  const { updateOrderStatus } = dependencies.updateOrderStatus
    ? dependencies
    : require('./orderService');
  const _id = ObjectId.isValid(orderId) ? new ObjectId(orderId) : orderId;
  const order = await db.collection('orders').findOne({ _id });
  if (!order) throw new HttpError(404, 'Order not found');
  if (String(order.assignedCourierId) !== String(courierId)) {
    throw new HttpError(403, 'Only the assigned courier can deliver this order');
  }
  if (order.status !== STATUS.ON_THE_WAY) {
    throw new HttpError(409, 'Order must be on_the_way before delivery');
  }
  const buffer = decodePhoto(photo);
  await verifyDeliveryCode(order, code, db);
  const fileId = dependencies.storeProofPhoto
    ? await dependencies.storeProofPhoto(order, buffer, photo.contentType, db)
    : await storeProofPhoto(order, buffer, photo.contentType, db);
  await db.collection('orders').updateOne(
    { _id, status: STATUS.ON_THE_WAY, assignedCourierId: String(courierId) },
    {
      $set: {
        deliveryProof: {
          fileId,
          contentType: photo.contentType,
          size: buffer.length,
          uploadedAt: new Date(),
          uploadedBy: String(courierId),
        },
        deliveryCodeVerifiedAt: new Date(),
        updatedAt: new Date(),
      },
    }
  );
  return updateOrderStatus(
    orderId,
    STATUS.DELIVERED,
    'courier',
    courierId,
    undefined,
    db,
    { deliveryProofVerified: true }
  );
}

async function downloadProofPhoto(order, db = getDB()) {
  const fileId = order.deliveryProof?.fileId;
  if (!fileId) throw new HttpError(404, 'Delivery proof photo not found');
  const client = getClient();
  const database = client ? client.db(db.databaseName) : db;
  const bucket = new GridFSBucket(database, { bucketName: 'deliveryProofs' });
  const chunks = [];
  await new Promise((resolve, reject) => {
    const stream = bucket.openDownloadStream(
      ObjectId.isValid(fileId) ? new ObjectId(fileId) : fileId
    );
    stream.on('data', (chunk) => chunks.push(chunk));
    stream.on('error', reject);
    stream.on('end', resolve);
  });
  return {
    buffer: Buffer.concat(chunks),
    contentType: order.deliveryProof.contentType || 'application/octet-stream',
  };
}

module.exports = {
  decodePhoto,
  deliverOrder,
  detectImageType,
  downloadProofPhoto,
  storeProofPhoto,
  verifyDeliveryCode,
};
