const express = require("express");
const router = express.Router();
const { googleLogin, refreshSession, revokeSession } = require("../controllers/authController");

// POST /api/auth/google
router.post("/google", googleLogin);
router.post("/refresh", refreshSession);
router.post("/logout", revokeSession);

module.exports = router;
