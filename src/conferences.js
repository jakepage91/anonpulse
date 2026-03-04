const CONFERENCES = [
  { slug: 'sreday-nyc', name: 'SREday NYC', emoji: '🏙️', location: 'New York'      },
  { slug: 'kubecon-na', name: 'KubeCon NA', emoji: '☸️',  location: 'North America' },
];

const CONFERENCE_MAP = Object.fromEntries(CONFERENCES.map(c => [c.slug, c]));

module.exports = { CONFERENCES, CONFERENCE_MAP };
