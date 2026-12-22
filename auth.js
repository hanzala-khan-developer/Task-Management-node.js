const jwt = require('jsonwebtoken');

function auth(req, res, next) {
  const token = req.headers.authorization?.split(' ')[1];
  if (!token) return res.status(401).json({ message: 'Token required' });

  try {
    req.user = jwt.verify(token, process.env.JWT_SECRET);
    next();
  } catch {
    res.status(401).json({ message: 'Invalid token' });
  }
}

function onlyManager(req, res, next) {
  if (req.user.role !== 'manager') {
    return res.status(403).json({ message: 'Manager access only' });
  }
  next();
}

module.exports = { auth, onlyManager };
