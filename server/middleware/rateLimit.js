'use strict';

const rateLimit = require('express-rate-limit');

const isDev = process.env.NODE_ENV !== 'production';

// Rate limiter for authentication actions (Login, Forgot Password, Reset Password)
const authLimiter = rateLimit({
    windowMs: 15 * 60 * 1000, // 15 minutes
    limit: isDev ? 10000 : 30, // 30 requests per 15 mins in production
    max: isDev ? 10000 : 30,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'Too many login or password reset attempts. Please try again after 15 minutes.' }
});

// Rate limiter for the public contact form (each submission sends an email)
const contactLimiter = rateLimit({
    windowMs: 60 * 60 * 1000, // 1 hour
    limit: isDev ? 10000 : 10,
    max: isDev ? 10000 : 10,
    standardHeaders: true,
    legacyHeaders: false,
    handler: (req, res) => {
        req.session.flash = { type: 'error', message: 'Too many messages sent from your network. Please try again in an hour or email us directly.' };
        res.redirect('/contact');
    }
});

// Rate limiter for portal registrations (Worker, Business, Prime Contractor)
const regLimiter = rateLimit({
    windowMs: 60 * 60 * 1000, // 1 hour
    limit: isDev ? 10000 : 20, // 20 registration attempts per hour in production
    max: isDev ? 10000 : 20,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'Too many registration attempts from this IP. Please try again after an hour.' }
});

// Public previews have their own budget so browsing demos cannot lock out account sign-in.
const demoLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: isDev ? 10000 : 30,
    max: isDev ? 10000 : 30,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'Too many demo requests. Please try again later.' }
});

module.exports = {
    authLimiter,
    demoLimiter,
    regLimiter,
    contactLimiter
};
