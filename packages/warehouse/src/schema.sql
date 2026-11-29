-- Rediker DI warehouse (MySQL 8.4). k12_* tables are loaded from the snapshot as extracted;
-- k12f_* tables are facts and rollups computed here, so every metric reads one governed shape.
-- Every statement ends with ";;" at the end of a line. Fact tables declare their primary key in the
-- CREATE ... AS SELECT itself: Azure Database for MySQL adds a hidden one to any table created without.

CREATE TABLE meta_build (
  build_id VARCHAR(40) PRIMARY KEY,
  state VARCHAR(16) NOT NULL,
  as_of_date DATE NOT NULL,
  completed_at DATETIME NOT NULL,
  source_server VARCHAR(80) NOT NULL,
  source_database VARCHAR(120) NOT NULL,
  extracted_at VARCHAR(40) NOT NULL,
  notes JSON NULL
);;

CREATE TABLE k12_school (school_id INT PRIMARY KEY, name VARCHAR(120) NOT NULL, code VARCHAR(20));;
CREATE TABLE k12_year (year_id INT PRIMARY KEY, school_id INT NOT NULL, name VARCHAR(20) NOT NULL, sort_order INT NOT NULL, is_active TINYINT NOT NULL);;
CREATE TABLE k12_term (term_id INT PRIMARY KEY, year_id INT NOT NULL, name VARCHAR(60) NOT NULL, short_name VARCHAR(10), term_type VARCHAR(12) NOT NULL, sort_order INT NOT NULL);;
CREATE TABLE k12_grade_level (grade_level_id INT PRIMARY KEY, year_id INT NOT NULL, name VARCHAR(30) NOT NULL, sort_order INT NOT NULL);;

CREATE TABLE k12_enrollment (
  enrollment_id INT PRIMARY KEY,
  student_key VARCHAR(30) NOT NULL,
  year_id INT NOT NULL,
  grade_level_id INT NULL,
  first_name VARCHAR(60), last_name VARCHAR(60),
  gender VARCHAR(16) NOT NULL,
  homeroom VARCHAR(20) NULL,
  entry_date DATE NULL, withdrawal_date DATE NULL,
  is_active TINYINT NOT NULL,
  birth_date DATE NULL,
  home_language VARCHAR(60) NULL,
  KEY (student_key), KEY (year_id)
);;

CREATE TABLE k12_staff (staff_id INT PRIMARY KEY, year_id INT NOT NULL, first_name VARCHAR(60), last_name VARCHAR(60), staff_type VARCHAR(30), is_admin TINYINT, is_active TINYINT);;
CREATE TABLE k12_course (course_id INT PRIMARY KEY, year_id INT NOT NULL, name VARCHAR(120) NOT NULL, department VARCHAR(80), credits DECIMAL(8,3), is_active TINYINT);;
CREATE TABLE k12_section (section_id INT PRIMARY KEY, year_id INT NOT NULL, course_id INT, staff_id INT NULL, name VARCHAR(120), room VARCHAR(40), capacity INT);;
CREATE TABLE k12_roster (section_id INT NOT NULL, enrollment_id INT NOT NULL, year_id INT NOT NULL, PRIMARY KEY (section_id, enrollment_id), KEY (enrollment_id));;
CREATE TABLE k12_school_day (day_id INT PRIMARY KEY, year_id INT NOT NULL, day_date DATE NOT NULL, membership DECIMAL(6,3));;
CREATE TABLE k12_attendance_code (code_id INT PRIMARY KEY, year_id INT NOT NULL, code VARCHAR(10) NOT NULL, description VARCHAR(60), category VARCHAR(20) NOT NULL, excused VARCHAR(16) NOT NULL);;
CREATE TABLE k12_daily_attendance (enrollment_id INT NOT NULL, year_id INT NOT NULL, day_id INT NOT NULL, day_date DATE NOT NULL, code_id INT NOT NULL, KEY (enrollment_id), KEY (year_id, day_date));;
-- One row per incident and infraction: an incident can name several infractions.
CREATE TABLE k12_incident (row_id INT AUTO_INCREMENT PRIMARY KEY, incident_id INT NOT NULL, year_id INT NOT NULL, enrollment_id INT NOT NULL, incident_date DATE NOT NULL, infraction_id INT NULL, KEY (incident_id), KEY (enrollment_id));;
CREATE TABLE k12_infraction (infraction_id INT PRIMARY KEY, year_id INT NOT NULL, code VARCHAR(20), description VARCHAR(120));;
CREATE TABLE k12_incident_action (incident_action_id INT PRIMARY KEY, incident_id INT NOT NULL, action_id INT, action_date DATE NULL, KEY (incident_id));;
CREATE TABLE k12_action (action_id INT PRIMARY KEY, year_id INT NOT NULL, code VARCHAR(20), description VARCHAR(120), action_type VARCHAR(30) NOT NULL);;
CREATE TABLE k12_contact (contact_id INT PRIMARY KEY, household_id VARCHAR(30) NULL, first_name VARCHAR(60), last_name VARCHAR(60), has_email TINYINT NOT NULL, has_phone TINYINT NOT NULL);;
CREATE TABLE k12_student_contact (enrollment_id INT NOT NULL, contact_id INT NOT NULL, relationship VARCHAR(40), is_primary TINYINT, is_emergency TINYINT, portal_access TINYINT, KEY (enrollment_id));;
CREATE TABLE k12_mark (mark_id INT PRIMARY KEY, enrollment_id INT NOT NULL, section_id INT, year_id INT NOT NULL, term_id INT, grade_symbol VARCHAR(10), quality_points DECIMAL(8,2));;
CREATE TABLE k12_source_count (measure VARCHAR(40) PRIMARY KEY, value BIGINT NOT NULL);;

-- ---- facts and rollups ---------------------------------------------------------------------------

-- Instructional days per year: calendar days with membership, plus any day attendance was taken on
-- (this school's calendars are incomplete, so attendance dates outside them still count).
-- attendance_recorded: whether attendance was really taken that year. Attendance is exception-based, so
-- a year with almost no absence or tardy rows is unrecorded, not perfect: its rates are "not measured",
-- never 100%. The test is at least one exception for every two enrolled students.
CREATE TABLE k12f_year_days AS
SELECT y.year_id, COUNT(DISTINCT d.day_date) AS school_days, MIN(d.day_date) AS first_day, MAX(d.day_date) AS last_day,
       (SELECT COUNT(*) FROM k12_enrollment e WHERE e.year_id = y.year_id AND e.is_active = 1) > 0
       AND (SELECT COUNT(*) FROM k12_daily_attendance a JOIN k12_attendance_code c ON c.code_id = a.code_id WHERE a.year_id = y.year_id AND c.code <> 'N')
         >= 0.5 * (SELECT COUNT(*) FROM k12_enrollment e WHERE e.year_id = y.year_id AND e.is_active = 1) AS attendance_recorded
FROM k12_year y
LEFT JOIN (
  SELECT year_id, day_date FROM k12_school_day WHERE membership > 0
  UNION SELECT year_id, day_date FROM k12_daily_attendance
) d ON d.year_id = y.year_id
GROUP BY y.year_id;;

-- One row per student per year, with everything Student 360 and the enrolment metrics need.
CREATE TABLE k12f_enrollment (PRIMARY KEY (enrollment_id)) AS
SELECT e.enrollment_id, e.student_key, e.year_id, y.name AS school_year, y.sort_order AS year_sort, y.is_active AS is_current_year,
       e.grade_level_id, COALESCE(g.name, 'Unknown') AS grade_level, COALESCE(g.sort_order, 99) AS grade_sort,
       e.first_name, e.last_name, CONCAT_WS(' ', e.first_name, e.last_name) AS student_name, e.gender,
       COALESCE(e.homeroom, 'None') AS homeroom, e.is_active, e.entry_date, e.withdrawal_date,
       COALESCE(e.home_language, 'Not recorded') AS home_language, e.birth_date,
       -- New: no enrolment in any earlier year. The first year on record is new by definition, so it is flagged.
       NOT EXISTS (SELECT 1 FROM k12_enrollment p JOIN k12_year py ON py.year_id = p.year_id WHERE p.student_key = e.student_key AND py.sort_order < y.sort_order) AS is_new,
       (y.sort_order = (SELECT MIN(sort_order) FROM k12_year)) AS is_first_year_on_record,
       -- Returning next year: enrolled in the following year (unknown for the last year on record).
       EXISTS (SELECT 1 FROM k12_enrollment n JOIN k12_year ny ON ny.year_id = n.year_id WHERE n.student_key = e.student_key AND ny.sort_order = y.sort_order + 1) AS returns_next_year,
       (y.sort_order = (SELECT MAX(y2.sort_order) FROM k12_year y2 JOIN k12_enrollment e2 ON e2.year_id = y2.year_id)) AS is_last_year_on_record
FROM k12_enrollment e
JOIN k12_year y ON y.year_id = e.year_id
LEFT JOIN k12_grade_level g ON g.grade_level_id = e.grade_level_id;;
ALTER TABLE k12f_enrollment ADD KEY (student_key), ADD KEY (year_id);;

-- Daily attendance with its code's meaning. Rows for days outside membership are kept but never count as absence.
CREATE TABLE k12f_attendance AS
SELECT a.enrollment_id, a.year_id, a.day_date, DATE_FORMAT(a.day_date, '%Y-%m') AS month_key, c.code, COALESCE(c.description, c.code) AS code_description, c.category, c.excused,
       CASE c.category WHEN 'absence' THEN 1.0 WHEN 'half_day_absence' THEN 0.5 ELSE 0 END AS absence_days,
       (c.category = 'tardy') AS is_tardy
FROM k12_daily_attendance a
JOIN k12_attendance_code c ON c.code_id = a.code_id;;
ALTER TABLE k12f_attendance ADD KEY (enrollment_id), ADD KEY (year_id);;

-- Per student-year attendance rollup. Chronic absence: absent 10% or more of the year's school days
-- (the common US definition; the threshold is the chronic_absence_pct setting in the semantic model).
CREATE TABLE k12f_attendance_summary (PRIMARY KEY (enrollment_id)) AS
-- In a year where attendance was not recorded every figure is NULL (not measured), never 0.
SELECT e.enrollment_id, e.year_id,
       CASE WHEN d.attendance_recorded THEN d.school_days END AS school_days,
       CASE WHEN d.attendance_recorded THEN COALESCE(SUM(a.absence_days), 0) END AS absence_days,
       CASE WHEN d.attendance_recorded THEN COALESCE(SUM(a.is_tardy), 0) END AS tardies,
       CASE WHEN d.attendance_recorded THEN COALESCE(SUM(CASE WHEN a.excused = 'Unexcused' THEN a.absence_days ELSE 0 END), 0) END AS unexcused_absence_days,
       CASE WHEN d.attendance_recorded AND d.school_days > 0 THEN COALESCE(SUM(a.absence_days), 0) / d.school_days * 100 END AS absence_pct
FROM k12_enrollment e
JOIN k12f_year_days d ON d.year_id = e.year_id
LEFT JOIN k12f_attendance a ON a.enrollment_id = e.enrollment_id
GROUP BY e.enrollment_id, e.year_id, d.school_days, d.attendance_recorded;;

-- Incidents with what happened and what was done, one row per incident and infraction.
CREATE TABLE k12f_incident (PRIMARY KEY (row_id)) AS
SELECT i.row_id, i.incident_id, i.year_id, i.enrollment_id, i.incident_date, DATE_FORMAT(i.incident_date, '%Y-%m') AS month_key,
       COALESCE(f.description, 'Not recorded') AS infraction,
       (SELECT COUNT(*) FROM k12_incident_action ia WHERE ia.incident_id = i.incident_id) AS actions,
       EXISTS (SELECT 1 FROM k12_incident_action ia JOIN k12_action ac ON ac.action_id = ia.action_id WHERE ia.incident_id = i.incident_id AND ac.action_type IN ('Internal suspension', 'External suspension')) AS led_to_suspension
FROM k12_incident i
LEFT JOIN k12_infraction f ON f.infraction_id = i.infraction_id;;
ALTER TABLE k12f_incident ADD KEY (incident_id), ADD KEY (enrollment_id), ADD KEY (year_id);;

CREATE TABLE k12f_incident_action AS
SELECT ia.incident_action_id, i.incident_id, i.year_id, i.enrollment_id, COALESCE(ac.description, 'Not recorded') AS action, COALESCE(ac.action_type, 'Other') AS action_type
FROM k12_incident_action ia
JOIN (SELECT DISTINCT incident_id, year_id, enrollment_id FROM k12_incident) i ON i.incident_id = ia.incident_id
LEFT JOIN k12_action ac ON ac.action_id = ia.action_id;;
ALTER TABLE k12f_incident_action ADD KEY (incident_id), ADD KEY (enrollment_id), ADD KEY (year_id);;

-- Per student-year behaviour rollup.
CREATE TABLE k12f_behavior_summary (PRIMARY KEY (enrollment_id)) AS
SELECT e.enrollment_id, e.year_id, COUNT(DISTINCT i.incident_id) AS incidents, COUNT(DISTINCT CASE WHEN i.led_to_suspension THEN i.incident_id END) AS suspensions
FROM k12_enrollment e LEFT JOIN k12f_incident i ON i.enrollment_id = e.enrollment_id
GROUP BY e.enrollment_id, e.year_id;;

-- Sections with course, department and teacher; class size from the roster.
CREATE TABLE k12f_section (PRIMARY KEY (section_id)) AS
SELECT s.section_id, s.year_id, s.name AS section_name, COALESCE(c.name, 'Unknown') AS course, COALESCE(c.department, 'No department') AS department,
       COALESCE(CONCAT_WS(' ', st.first_name, st.last_name), 'Unassigned') AS teacher, s.staff_id, s.room, s.capacity,
       (SELECT COUNT(*) FROM k12_roster r WHERE r.section_id = s.section_id) AS enrolled
FROM k12_section s
LEFT JOIN k12_course c ON c.course_id = s.course_id
LEFT JOIN k12_staff st ON st.staff_id = s.staff_id;;
ALTER TABLE k12f_section ADD KEY (year_id);;

-- Contact coverage per student-year: guardians on file, an emergency contact, a way to reach them.
CREATE TABLE k12f_contact_summary (PRIMARY KEY (enrollment_id)) AS
SELECT e.enrollment_id, e.year_id,
       COUNT(sc.contact_id) AS contacts,
       COALESCE(SUM(sc.is_emergency), 0) AS emergency_contacts,
       COALESCE(SUM(sc.is_primary), 0) AS primary_contacts,
       COALESCE(SUM(c.has_email), 0) AS contacts_with_email,
       COALESCE(SUM(c.has_phone), 0) AS contacts_with_phone,
       COALESCE(SUM(sc.portal_access), 0) AS portal_contacts
FROM k12_enrollment e
LEFT JOIN k12_student_contact sc ON sc.enrollment_id = e.enrollment_id
LEFT JOIN k12_contact c ON c.contact_id = sc.contact_id
GROUP BY e.enrollment_id, e.year_id;;

-- Marks with term, course and teacher. Almost empty in this demo school; kept so the gap is visible.
CREATE TABLE k12f_mark AS
SELECT m.mark_id, m.enrollment_id, m.year_id, COALESCE(t.name, 'Unknown') AS term, m.grade_symbol, m.quality_points,
       COALESCE(s.course, 'Unknown') AS course, COALESCE(s.department, 'No department') AS department, COALESCE(s.teacher, 'Unassigned') AS teacher
FROM k12_mark m
LEFT JOIN k12_term t ON t.term_id = m.term_id
LEFT JOIN k12f_section s ON s.section_id = m.section_id;;
