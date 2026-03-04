const express = require('express');
const path = require('path');
const { pool } = require('../db');
const { CONFERENCES } = require('../conferences');

const router = express.Router();

router.get('/feed', (req, res) => {
  res.sendFile(path.join(__dirname, '..', 'views', 'feed.html'));
});

router.get('/forum', (req, res) => {
  res.sendFile(path.join(__dirname, '..', 'views', 'forum.html'));
});

router.get('/api/submissions', async (req, res) => {
  try {
    const { conference } = req.query;
    let query = 'SELECT id, question1, question2, conference, created_at FROM submissions';
    const params = [];

    if (conference) {
      query += ' WHERE conference = $1';
      params.push(conference);
    }

    query += ' ORDER BY created_at DESC';
    const result = await pool.query(query, params);
    res.json(result.rows);
  } catch (err) {
    console.error('Query failed:', err.message);
    res.status(500).json({ error: 'Failed to fetch submissions' });
  }
});

router.get('/api/conferences', async (req, res) => {
  try {
    const result = await pool.query(`
      SELECT conference AS slug, COUNT(*)::int AS count
      FROM submissions
      GROUP BY conference
    `);
    const countMap = Object.fromEntries(result.rows.map(r => [r.slug, r.count]));
    const data = CONFERENCES.map(c => ({ ...c, count: countMap[c.slug] || 0 }));
    res.json(data);
  } catch (err) {
    console.error('Conferences query failed:', err.message);
    res.status(500).json({ error: 'Failed to fetch conferences' });
  }
});

module.exports = router;
