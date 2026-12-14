-- MySQL syntax. Sample data for SQL practice rounds.
CREATE TABLE leads (
  id INT PRIMARY KEY, name VARCHAR(50), phone VARCHAR(15),
  stage VARCHAR(10), owner VARCHAR(30), created_at DATETIME
);
CREATE TABLE messages (
  id INT PRIMARY KEY, lead_id INT, text VARCHAR(200), sent_at DATETIME
);
INSERT INTO leads VALUES
 (1,'Asha','9876543210','closed','Ravi','2026-12-08 10:00:00'),
 (2,'Bimal','9876543211','qualified','Ravi','2026-12-09 11:30:00'),
 (3,'Chitra','9876543212','closed','Sneha','2026-12-09 23:59:59'),
 (4,'Dev','9876543213','new','Sneha','2026-12-14 09:00:00'),
 (5,'Asha K','9876543210','new',NULL,'2026-12-14 12:00:00'),
 (6,'Esha','9876543215','closed','Ravi','2026-12-15 00:00:00');
INSERT INTO messages VALUES
 (1,1,'Hi','2026-12-08 10:01:00'),(2,1,'Price?','2026-12-08 10:05:00'),
 (3,2,'Book appointment','2026-12-09 11:31:00'),(4,3,'Hello','2026-12-09 23:59:59');

-- Q1: leads per stage (NULL-safe, includes all stages present)
SELECT stage, COUNT(*) AS total FROM leads GROUP BY stage ORDER BY total DESC;

-- Q2: leads created per day, 8 to 14 Dec (date boundary: use < next day, not <= 14 Dec 00:00)
SELECT DATE(created_at) AS day, COUNT(*) AS total
FROM leads
WHERE created_at >= '2026-12-08' AND created_at < '2026-12-15'
GROUP BY DATE(created_at) ORDER BY day;

-- Q3: duplicate phone numbers
SELECT phone, COUNT(*) AS times FROM leads GROUP BY phone HAVING COUNT(*) > 1;

-- Q4: leads who never sent a message (LEFT JOIN + IS NULL)
SELECT l.id, l.name FROM leads l LEFT JOIN messages m ON m.lead_id = l.id WHERE m.id IS NULL;

-- Q5: owner(s) with the most closed leads (handles ties; NULL owners excluded)
SELECT owner, COUNT(*) AS closed_count
FROM leads WHERE stage = 'closed' AND owner IS NOT NULL
GROUP BY owner
HAVING COUNT(*) = (
  SELECT MAX(c) FROM (
    SELECT COUNT(*) AS c FROM leads WHERE stage = 'closed' AND owner IS NOT NULL GROUP BY owner
  ) t
);

-- Q6: latest message per lead
SELECT l.name, m.text, m.sent_at
FROM leads l JOIN messages m ON m.lead_id = l.id
WHERE m.sent_at = (SELECT MAX(sent_at) FROM messages WHERE lead_id = l.id);
