const {
  verifyGoogleToken,
  isEmailWhitelisted,
  generateJWT,
} = require("../services/authService");
const { findOrCreateUser } = require("../services/userService");
const crypto = require("crypto");
const RefreshToken = require("../models/RefreshToken");

const createRefreshToken = async (userId) => {
  const rawToken = crypto.randomBytes(48).toString("base64url");
  const expiresAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);
  await RefreshToken.create({
    user: userId,
    tokenHash: crypto.createHash("sha256").update(rawToken).digest("hex"),
    expiresAt,
  });
  return rawToken;
};

const refreshSession = async (req, res) => {
  try {
    const { refreshToken } = req.body || {};
    if (typeof refreshToken !== "string" || !refreshToken) {
      return res.status(400).json({ success: false, message: "refreshToken is required" });
    }
    const tokenHash = crypto.createHash("sha256").update(refreshToken).digest("hex");
    const stored = await RefreshToken.findOne({ tokenHash, expiresAt: { $gt: new Date() } });
    if (!stored) return res.status(401).json({ success: false, message: "Refresh token is invalid or expired" });
    const User = require("../models/User");
    const user = await User.findById(stored.user);
    if (!user) {
      await stored.deleteOne();
      return res.status(401).json({ success: false, message: "User session no longer exists" });
    }
    const token = generateJWT(user);
    const nextRefreshToken = await createRefreshToken(user._id);
    await stored.deleteOne();
    return res.json({ success: true, token, refreshToken: nextRefreshToken });
  } catch (error) {
    return res.status(500).json({ success: false, message: "Could not refresh session" });
  }
};

const revokeSession = async (req, res) => {
  const { refreshToken } = req.body || {};
  if (typeof refreshToken === "string" && refreshToken) {
    const tokenHash = crypto.createHash("sha256").update(refreshToken).digest("hex");
    await RefreshToken.deleteOne({ tokenHash });
  }
  return res.status(204).end();
};

/**
 * POST /api/auth/google
 * Body: { idToken: string }
 *
 * Flow:
 *  1. Verify Google ID token
 *  2. Normalise & check email against whitelist
 *  3. Find-or-create the user record
 *  4. Return a signed JWT
 */
const googleLogin = async (req, res) => {
  const { idToken } = req.body || {};

  if (!idToken) {
    return res
      .status(400)
      .json({ success: false, message: "idToken is required" });
  }

  // 1. Verify with Google
  let payload;
  try {
    payload = await verifyGoogleToken(idToken);
  } catch (err) {
    console.warn("[auth] Google token verification failed:", err.message);
    return res
      .status(401)
      .json({ success: false, message: "Invalid Google token" });
  }

  // 2. Extract and validate profile
  const { sub: googleId, email, name, picture } = payload;

  if (!email) {
    return res
      .status(400)
      .json({ success: false, message: "Google account has no email" });
  }

  const normalisedEmail = email.trim().toLowerCase();

  // 3. Decide login flow
  // Clients can request scope='budget' to allow public sign-in (for wedding-budget page)
  const scope = (req.body && req.body.scope) || "dashboard";
  const whitelisted = isEmailWhitelisted(normalisedEmail);

  if (scope !== "budget" && !whitelisted) {
    // Dashboard-only flow: enforce whitelist
    console.warn("[auth] Unauthorised login attempt:", normalisedEmail);
    return res.status(403).json({
      success: false,
      message: "Access denied. Your account is not authorised.",
    });
  }

  // 4. Find or create user. New accounts created via budget flow get role 'user' unless whitelisted.
  let user;
  try {
    const roleForCreate = whitelisted ? "admin" : "user";
    // If dashboard scope and whitelisted, keep admin; if budget scope, allow public user creation
    user = await findOrCreateUser({
      googleId,
      email: normalisedEmail,
      name,
      picture,
      role: roleForCreate,
    });
  } catch (err) {
    console.error("[auth] User upsert error:", err.message);
    return res
      .status(500)
      .json({ success: false, message: "Authentication error" });
  }

  // 5. Issue JWT
  let token;
  try {
    token = generateJWT(user);
  } catch (err) {
    console.error("[auth] JWT generation error:", err.message);
    return res
      .status(500)
      .json({ success: false, message: "Could not generate session token" });
  }

  let refreshToken;
  try {
    refreshToken = await createRefreshToken(user._id);
  } catch (err) {
    console.error("[auth] Refresh token creation error:", err.message);
    return res.status(500).json({ success: false, message: "Could not create session" });
  }

  return res.status(200).json({
    success: true,
    token,
    refreshToken,
    user: {
      email: user.email,
      name: user.name,
      picture: user.picture,
      role: user.role,
    },
  });
};

module.exports = { googleLogin, refreshSession, revokeSession };
