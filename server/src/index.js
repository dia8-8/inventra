require("dotenv").config();
// Forward errors thrown/rejected inside async route handlers to the error middleware
// instead of crashing the whole process (Express 4 doesn't do this on its own).
require("express-async-errors");
const express = require("express");
const cors = require("cors");
const morgan = require("morgan");

const authRoutes = require("./routes/auth");
const userRoutes = require("./routes/users");
const customerRoutes = require("./routes/customers");
const productRoutes = require("./routes/products");
const inventoryRoutes = require("./routes/inventory");
const orderRoutes = require("./routes/orders");
const dashboardRoutes = require("./routes/dashboard");
const settingsRoutes = require("./routes/settings");
const supplierRoutes = require("./routes/suppliers");
const expenseRoutes = require("./routes/expenses");
const reportRoutes = require("./routes/reports");
const activityLogRoutes = require("./routes/activityLog");
const platformRoutes = require("./routes/platform");
const taxRoutes = require("./routes/taxes");
const categoryRoutes = require("./routes/categories");
const storageAreaRoutes = require("./routes/storageAreas");
const deliveryRouteRoutes = require("./routes/deliveryRoutes");
const recurringOrderRoutes = require("./routes/recurringOrders");
const calendarRoutes = require("./routes/calendar");
const { startRecurringScheduler } = require("./lib/recurring");
const { ensureSuperAdmin } = require("./lib/bootstrap");

const app = express();
// Behind Railway's proxy: use the real client IP (needed for rate limiting)
app.set("trust proxy", 1);

const allowedOrigins = (process.env.CLIENT_ORIGIN || "http://localhost:5173").split(",").map((o) => o.trim());
app.use(cors({ origin: allowedOrigins }));
// Settings carry the invoice layout, which may include a small logo as a data URL
app.use("/api/settings", express.json({ limit: "512kb" }));
app.use(express.json());
app.use(morgan("dev"));

app.get("/api/health", (req, res) => res.json({ ok: true }));

app.use("/api/auth", authRoutes);
app.use("/api/users", userRoutes);
app.use("/api/customers", customerRoutes);
app.use("/api/products", productRoutes);
app.use("/api/inventory", inventoryRoutes);
app.use("/api/orders", orderRoutes);
app.use("/api/dashboard", dashboardRoutes);
app.use("/api/settings", settingsRoutes);
app.use("/api/suppliers", supplierRoutes);
app.use("/api/expenses", expenseRoutes);
app.use("/api/reports", reportRoutes);
app.use("/api/activity-log", activityLogRoutes);
app.use("/api/platform", platformRoutes);
app.use("/api/taxes", taxRoutes);
app.use("/api/categories", categoryRoutes);
app.use("/api/storage-areas", storageAreaRoutes);
app.use("/api/delivery-routes", deliveryRouteRoutes);
app.use("/api/recurring-orders", recurringOrderRoutes);
app.use("/api/calendar", calendarRoutes);

app.use((err, req, res, next) => {
  if (err.status === 413 || err.type === "entity.too.large") {
    return res.status(413).json({ error: "That is too large to save. Try a smaller image." });
  }
  console.error(err);
  res.status(500).json({ error: "Internal server error" });
});

const port = process.env.PORT || 4000;
app.listen(port, () => {
  console.log(`Server listening on port ${port}`);
  ensureSuperAdmin().catch((err) => console.error("Super admin bootstrap failed:", err));
  // fixed orders create their upcoming orders on a timer
  startRecurringScheduler();
});
