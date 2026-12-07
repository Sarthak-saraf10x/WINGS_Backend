require('dotenv').config();
const express = require('express');
const cors = require('cors');
const path = require('path');
const connectDB = async () => {
  const db = require('./config/db');
  await db();
};
const { initCronJobs } = require('./services/cronService');

// Import routes
const adminRoutes = require('./routes/adminRoutes');
const packageRoutes = require('./routes/packageRoutes');
const galleryRoutes = require('./routes/galleryRoutes');
const bookingRoutes = require('./routes/bookingRoutes');
const contactRoutes = require('./routes/contactRoutes');
const reviewRoutes = require('./routes/reviewRoutes');
const vehicleRoutes = require('./routes/vehicleRoutes');
const rentalRoutes = require('./routes/rentalRoutes');
const aggregatorRoutes = require('./routes/aggregatorRoutes');

const app = express();

// Database Connection (run initial cron/review seed once initial connect attempt settles)
connectDB().finally(() => {
  initCronJobs();
});

// Middleware
app.use(cors({
  origin: '*', // Allow all origins for development, can restrict to frontend URL in production
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization']
}));
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// Request logging middleware
app.use((req, res, next) => {
  console.log(`[${new Date().toISOString()}] ${req.method} ${req.url}`);
  next();
});

// Mounting routes
app.use('/api/admin', adminRoutes);
app.use('/api/packages', packageRoutes);
app.use('/api/gallery', galleryRoutes);
app.use('/api/bookings', bookingRoutes);
app.use('/api/contact', contactRoutes);
app.use('/api/reviews', reviewRoutes);
app.use('/api/vehicles', vehicleRoutes);
app.use('/api/rentals', rentalRoutes);
app.use('/api/aggregator', aggregatorRoutes);

// Health check route (used by frontend warm-up ping to avoid Render cold starts)
app.get('/api/health', (req, res) => {
  res.json({ status: 'ok', timestamp: new Date() });
});

// Public driver self-enrollment routes (supports /join-driver?token=... and /drivers/enroll/:token)
const wingsUiDir = path.resolve(__dirname, '../WingsUI');
app.get('/join-driver', (req, res) => {
  res.sendFile(path.join(wingsUiDir, 'join-driver.html'));
});
app.get('/drivers/enroll/:token', (req, res) => {
  res.sendFile(path.join(wingsUiDir, 'join-driver.html'));
});
app.use(express.static(wingsUiDir));

// Root route
app.get('/', (req, res) => {
  res.json({
    message: 'Welcome to Wings Tours & Travels API',
    status: 'Healthy',
    timestamp: new Date()
  });
});

// Error handling middleware
app.use((err, req, res, next) => {
  console.error(`Error: ${err.message}`);
  res.status(err.status || 500).json({
    success: false,
    message: err.message || 'Internal Server Error'
  });
});

// Start Server (cron jobs start once DB connection attempt settles)
const PORT = process.env.PORT || 5000;
const server = app.listen(PORT, () => {
  console.log(`🚀 Server running in ${process.env.NODE_ENV || 'development'} mode on port ${PORT}`);
});

process.on('unhandledRejection', (err, promise) => {
  console.error(`Unhandled Rejection: ${err.message}`);
  // Close server & exit process
  // server.close(() => process.exit(1));
});
