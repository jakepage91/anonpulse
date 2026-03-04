const express = require('express');
const path = require('path');
const { pool } = require('../db');
const { CONFERENCE_MAP } = require('../conferences');

const router = express.Router();

router.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, '..', 'views', 'submit.html'));
});

router.post('/submit', async (req, res) => {
  const { question1, question2, conference } = req.body;

  if (!question1 || !question2 || !conference) {
    return res.status(400).json({ error: 'All fields are required' });
  }

  if (!CONFERENCE_MAP[conference]) {
    return res.status(400).json({ error: 'Invalid conference' });
  }

  const q1 = String(question1).trim().slice(0, 2000);
  const q2 = String(question2).trim().slice(0, 2000);

  if (!q1 || !q2) {
    return res.status(400).json({ error: 'Answers cannot be blank' });
  }

  try {
    await pool.query(
      'INSERT INTO submissions (question1, question2, conference) VALUES ($1, $2, $3)',
      [q1, q2, conference]
    );
    res.status(201).json({ ok: true });
  } catch (err) {
    console.error('Insert failed:', err.message);
    res.status(500).json({ error: 'Failed to save submission' });
  }
});

module.exports = router;
