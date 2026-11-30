-- Rediker AdminPlus cloud DB -> Rediker DI warehouse: the extract queries (T-SQL, read-only).
-- Each "-- @table <name>" section is one query; its result is written to .snapshot/<name>.csv and
-- loaded into k12_<name>. All cleaning of the source happens here, in one reviewed place:
--   * Student/Staff rows are per school year; the person is UniqueID.
--   * Year-scoped lookups (grade levels, codes, courses) are joined on YearID as well as their key.
--   * Soft deletes in three dialects: DeleteStatus = 0 (bit), IsDeleted = 0 (bit), and
--     SectionStudent's DeleteStatus <> 'D' (a letter).
--   * 1900-01-01 is the source's "no date" and is never a real date.
--   * Discipline is copied forward at year rollover; only some copies are removed (see @table incident).
--   * Only what DI needs is taken: no passwords, photos, addresses, e-mails, phone numbers,
--     medical, IEP or fee fields.

-- @table school
SELECT SchoolID AS school_id, SchoolName AS name, SchoolCode AS code
FROM School WHERE DeleteStatus = 0;

-- @table year
SELECT YearID AS year_id, SchoolID AS school_id, YearName AS name, SortOrder AS sort_order,
       CAST(ActiveYear AS int) AS is_active
FROM APYear WHERE DeleteStatus = 0;

-- @table term
-- Marking periods that carry grades (PERIOD, EXAM, FINAL); UNUSED and COMMENT slots are dropped.
SELECT MarkingperiodID AS term_id, YearID AS year_id, LTRIM(RTRIM(CharName25)) AS name,
       LTRIM(RTRIM(CharName5)) AS short_name, MarkingperiodType AS term_type,
       ROW_NUMBER() OVER (PARTITION BY YearID ORDER BY MarkingperiodID) AS sort_order
FROM Markingperiod
WHERE DeleteStatus = 0 AND MarkingperiodType IN ('PERIOD', 'EXAM', 'FINAL');

-- @table grade_level
SELECT GradelevelID AS grade_level_id, YearID AS year_id, LTRIM(RTRIM(GradelevelName)) AS name, SortOrder AS sort_order
FROM Gradelevel WHERE DeleteStatus = 0;

-- @table enrollment
-- One row per student per school year. Birth date comes from the school's demographic field
-- labelled "Birth Date" (APField29 in vw_APGetStudentDemographics for this school).
SELECT s.StudentID AS enrollment_id, s.UniqueID AS student_key, s.YearID AS year_id,
       s.GradelevelID AS grade_level_id, LTRIM(RTRIM(s.FirstName)) AS first_name, LTRIM(RTRIM(s.LastName)) AS last_name,
       CASE UPPER(LTRIM(RTRIM(s.Gender))) WHEN 'M' THEN 'Male' WHEN 'F' THEN 'Female' ELSE 'Not recorded' END AS gender,
       NULLIF(LTRIM(RTRIM(s.HomeRoom)), '') AS homeroom,
       CASE WHEN s.EntryDate > '1901-01-01' THEN CONVERT(char(10), s.EntryDate, 23) END AS entry_date,
       CASE WHEN s.WithdrawalDate > '1901-01-01' THEN CONVERT(char(10), s.WithdrawalDate, 23) END AS withdrawal_date,
       CAST(s.Active AS int) AS is_active,
       CONVERT(char(10), TRY_CONVERT(date, sd.APField29), 23) AS birth_date,
       lm.LanguageName AS home_language
FROM Student s
LEFT JOIN studentdemographics sd ON sd.StudentID = s.StudentID
LEFT JOIN LanguageMaster lm ON lm.LanguageID = s.LanguageID AND lm.IsDeleted = 0
WHERE s.DeleteStatus = 0 AND s.UniqueID IS NOT NULL;

-- @table staff
SELECT StaffID AS staff_id, YearID AS year_id, LTRIM(RTRIM(FirstName)) AS first_name, LTRIM(RTRIM(LastName)) AS last_name,
       NULLIF(LTRIM(RTRIM(StaffType)), '') AS staff_type, CAST(IsAdminUser AS int) AS is_admin, CAST(Active AS int) AS is_active
FROM Staff WHERE DeleteStatus = 0;

-- @table course
SELECT c.CourseID AS course_id, c.YearID AS year_id, LTRIM(RTRIM(c.CourseName)) AS name,
       NULLIF(LTRIM(RTRIM(d.DepartmentName)), '') AS department, c.Credits AS credits, CAST(c.Active AS int) AS is_active
FROM Course c
LEFT JOIN Department d ON d.DepartmentID = c.DepartmentID AND d.YearID = c.YearID AND d.DeleteStatus = 0
WHERE c.DeleteStatus = 0;

-- @table section
SELECT SectionID AS section_id, YearID AS year_id, CourseID AS course_id, NULLIF(StaffID, 0) AS staff_id,
       LTRIM(RTRIM(SectionName)) AS name, NULLIF(LTRIM(RTRIM(Room)), '') AS room, SectionSize AS capacity
FROM Section WHERE DeleteStatus = 0;

-- @table roster
-- SectionStudent's DeleteStatus is a letter, not a bit: 'D' is deleted (8,583 rows here).
SELECT DISTINCT SectionID AS section_id, StudentID AS enrollment_id, YearID AS year_id
FROM SectionStudent WHERE COALESCE(DeleteStatus, '') <> 'D';

-- @table school_day
SELECT DayID AS day_id, YearID AS year_id, CONVERT(char(10), CalendarDate, 23) AS day_date, MembershipValue AS membership
FROM MasterCalendar
WHERE DeleteStatus = 0 AND CalendarDate > '1901-01-01';

-- @table attendance_code
-- N (NON-MEMBER) is not an absence: it marks days a student was not enrolled.
SELECT AttendancecodeID AS code_id, YearID AS year_id, LTRIM(RTRIM(AttendancecodeName)) AS code,
       LTRIM(RTRIM(AttendancecodeDescription)) AS description,
       CASE
         WHEN AttendancecodeName = 'N' THEN 'non_member'
         WHEN AttendancecodeName LIKE 'T%' THEN 'tardy'
         WHEN AttendancecodeName LIKE 'H%' THEN 'half_day_absence'
         WHEN AttendancecodeName LIKE 'A%' THEN 'absence'
         WHEN AttendancecodeName LIKE 'D%' THEN 'dismissal'
         WHEN AttendancecodeName = 'FT' THEN 'school_activity'
         ELSE 'other'
       END AS category,
       CASE WHEN AttendancecodeName IN ('AEMD', 'FT') OR AttendancecodeName LIKE '_E%' THEN 'Excused'
            WHEN AttendancecodeName LIKE '_U%' THEN 'Unexcused' ELSE 'Not specified' END AS excused
FROM Attendancecode WHERE DeleteStatus = 0;

-- @table daily_attendance
-- Exception-based: a row exists only when a student was absent, late or not a member that day.
SELECT a.StudentID AS enrollment_id, a.YearID AS year_id, a.DayID AS day_id,
       CONVERT(char(10), mc.CalendarDate, 23) AS day_date, a.AttendancecodeID1 AS code_id
FROM OfficeDailyAttendance a
JOIN MasterCalendar mc ON mc.DayID = a.DayID AND mc.YearID = a.YearID AND mc.CalendarDate > '1901-01-01'
WHERE a.AttendancecodeID1 IS NOT NULL;

-- @table incident
-- Incidents are copied into later years at rollover. This removes only the copies that kept the same
-- infraction ID (about 7,300 rows). Most copies get that year's new infraction ID and survive: matched by
-- student, date and infraction NAME there are about 33,000 distinct incidents, against about 99,400 kept.
-- OPEN: whether to match by name (which leaves the current year almost without incidents) or keep each
-- year as AdminPlus holds it. Incidents with a different infraction on one day are different incidents.
WITH ev AS (
  SELECT i.IncidentID, i.YearID, i.StudentID, CAST(i.IncidentDate AS date) AS d, ii.InfractionListID,
         ROW_NUMBER() OVER (PARTITION BY s.UniqueID, CAST(i.IncidentDate AS date), ii.InfractionListID, CAST(i.Comments AS nvarchar(400))
                            ORDER BY i.YearID, i.IncidentID) AS rn
  FROM Incidents i
  JOIN Student s ON s.StudentID = i.StudentID
  LEFT JOIN IncidentInfractions ii ON ii.IncidentID = i.IncidentID AND ii.IsDeleted = 0
  WHERE i.IsDeleted = 0 AND i.IncidentDate > '1901-01-01'
)
SELECT IncidentID AS incident_id, YearID AS year_id, StudentID AS enrollment_id,
       CONVERT(char(10), d, 23) AS incident_date, InfractionListID AS infraction_id
FROM ev WHERE rn = 1;

-- @table infraction
SELECT InfractionListID AS infraction_id, YearID AS year_id, LTRIM(RTRIM(Code)) AS code, LTRIM(RTRIM(Description)) AS description
FROM InfractionList WHERE IsDeleted = 0;

-- @table incident_action
-- Joined to the kept incidents in the loader, so copies' actions fall away with them.
SELECT IncidentActionID AS incident_action_id, IncidentID AS incident_id, ActionListID AS action_id,
       CASE WHEN IncidentActionDate > '1901-01-01' THEN CONVERT(char(10), IncidentActionDate, 23) END AS action_date
FROM IncidentActions WHERE IsDeleted = 0;

-- @table action
SELECT ActionID AS action_id, YearID AS year_id, LTRIM(RTRIM(Code)) AS code, LTRIM(RTRIM(Description)) AS description,
       CASE WHEN Description LIKE '%extern%suspen%' THEN 'External suspension'
            WHEN Description LIKE '%suspen%' THEN 'Internal suspension'
            WHEN Description LIKE '%detention%' THEN 'Detention'
            WHEN Description LIKE '%expel%' THEN 'Expulsion'
            ELSE 'Other' END AS action_type
FROM ActionList WHERE IsDeleted = 0;

-- @table contact
-- Whether an e-mail or phone is on file is taken, never the value.
SELECT ContactID AS contact_id, NULLIF(LTRIM(RTRIM(HouseholdID)), '') AS household_id,
       LTRIM(RTRIM(FirstName)) AS first_name, LTRIM(RTRIM(LastName)) AS last_name,
       CASE WHEN LTRIM(COALESCE(HomeEmail, '')) <> '' OR LTRIM(COALESCE(OfficeEmail, '')) <> '' THEN 1 ELSE 0 END AS has_email,
       CASE WHEN LTRIM(COALESCE(Mobile, '')) <> '' OR LTRIM(COALESCE(HomePhone, '')) <> '' OR LTRIM(COALESCE(OfficePhone, '')) <> '' THEN 1 ELSE 0 END AS has_phone
FROM Contact WHERE DeleteStatus = 0;

-- @table student_contact
SELECT sc.StudentID AS enrollment_id, sc.ContactID AS contact_id, NULLIF(LTRIM(RTRIM(r.RelationshipName)), '') AS relationship,
       CAST(sc.PrimaryContact AS int) AS is_primary, CAST(sc.EmergencyContact AS int) AS is_emergency, CAST(sc.WebAccess AS int) AS portal_access
FROM StudentContact sc
LEFT JOIN Relationship r ON r.RelationshipID = sc.RelationshipID AND r.DeleteStatus = 0
WHERE sc.IsDeleted = 0;

-- @table mark
-- Report-card marks that carry a grade. In this demo school almost every row is blank (about 85 a
-- year have a symbol), so only graded rows are taken.
SELECT g.MarkingPeriodGradeID AS mark_id, g.StudentID AS enrollment_id, g.SectionID AS section_id, g.YearID AS year_id,
       g.MarkingPeriodID AS term_id, LTRIM(RTRIM(gt.GradeSymbol)) AS grade_symbol, gt.QualityPoint AS quality_points
FROM APCloudMarkingPeriodGrades g
JOIN GradeTable gt ON gt.GradeTableID = g.GradeTableID AND gt.YearID = g.YearID
WHERE g.IsDeleted = 0 AND LTRIM(RTRIM(gt.GradeSymbol)) <> '';

-- @table source_counts
-- What the source holds, for the build log and Data Quality: rows the extract deliberately left out.
SELECT 'marks_total' AS measure, COUNT(*) AS value FROM APCloudMarkingPeriodGrades WHERE IsDeleted = 0
UNION ALL SELECT 'incidents_total', COUNT(*) FROM Incidents WHERE IsDeleted = 0
UNION ALL SELECT 'incidents_undated', COUNT(*) FROM Incidents WHERE IsDeleted = 0 AND IncidentDate <= '1901-01-01'
UNION ALL SELECT 'attendance_total', COUNT(*) FROM OfficeDailyAttendance
UNION ALL SELECT 'students_total', COUNT(*) FROM Student WHERE DeleteStatus = 0
UNION ALL SELECT 'gpa_records', COUNT(*) FROM APCloudStudentGPA
UNION ALL SELECT 'gpa_records_with_value', COUNT(*) FROM APCloudStudentGPA WHERE SimpleGPA > 0;
