const mongoose = require('mongoose');

const connectDB = async () => {
  const primaryUri = process.env.MONGO_URI;
  const localUris = process.env.LOCAL_MONGO_URI
    ? [process.env.LOCAL_MONGO_URI]
    : ['mongodb://127.0.0.1:27017/wing_tours_travels', 'mongodb://127.0.0.1:27018/wing_tours_travels'];

  if (primaryUri) {
    try {
      const conn = await mongoose.connect(primaryUri, { serverSelectionTimeoutMS: 8000 });
      console.log(`MongoDB Connected: ${conn.connection.host}`);
      return true;
    } catch (primaryErr) {
      console.warn(`Primary MongoDB connection failed: ${primaryErr.message}. Trying local MongoDB...`);
    }
  }

  let lastLocalErr = null;
  for (const uri of localUris) {
    try {
      const conn = await mongoose.connect(uri, { serverSelectionTimeoutMS: 2000 });
      console.log(`MongoDB Connected (Local): ${conn.connection.host}:${conn.connection.port}`);
      return true;
    } catch (error) {
      lastLocalErr = error;
    }
  }

  console.warn(`⚠️ MongoDB offline (${lastLocalErr ? lastLocalErr.message : 'Unable to reach MongoDB'}).`);
  console.warn('ℹ️ Server is running in offline/mock-store mode. Start local DB via `npm run db:local` (or whitelist IP in MongoDB Atlas).');
  return false;
};

module.exports = connectDB;

