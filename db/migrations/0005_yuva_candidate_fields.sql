-- Yuva Brigade template: student details printed on the paper (in Kannada: ವಿದ್ಯಾರ್ಥಿಯ ಹೆಸರು, ಶಾಲೆಯ ಹೆಸರು,
-- ತರಗತಿ, ಕ್ರಮ ಸಂಖ್ಯೆ (ರೋಲ್ ನಂಬರ್), ಪೋಷಕರ ಮೊಬೈಲ್ ನಂಬರ್). Only a template that still has the original
-- default fields (Name, Roll No) is changed; a field list someone has edited is kept as it is.
UPDATE templates
SET settings_json = json_set(settings_json, '$.candidateFields', json('["Name","School Name","Class","Roll No","Parent''s Mobile No"]')),
    version = version + 1
WHERE id = 'builtin-yuva-brigade'
  AND (json_type(settings_json, '$.candidateFields') IS NULL
    OR json_extract(settings_json, '$.candidateFields') = '["Name","Roll No"]');
