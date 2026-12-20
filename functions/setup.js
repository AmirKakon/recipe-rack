const functions = require("firebase-functions/v1");
const { initializeApp } = require("firebase-admin/app");
const { getFirestore, Timestamp } = require("firebase-admin/firestore");
const express = require("express");
const cors = require("cors");
const { apiCorsOptions, mcpCorsOptions } = require("./cors-config");

const logger = functions.logger;

initializeApp();

const app = express();

// Allow larger bodies so base64-encoded recipe images can be uploaded.
app.use(express.json({ limit: "10mb" }));

// Phase 1 step 1.9(b): split CORS. REST (/api/*) is allowlisted to the
// web app's origins; MCP (/mcp) stays permissive per design §8 (auth,
// not CORS, protects tool calls). See cors-config.js.
app.use("/mcp", cors(mcpCorsOptions));
app.use("/api", cors(apiCorsOptions));

const db = getFirestore();

const STORAGE_BUCKET = "recipe-rack-ighp8.firebasestorage.app";

module.exports = { app, functions, logger, db, Timestamp, STORAGE_BUCKET };