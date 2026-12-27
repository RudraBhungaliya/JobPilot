-- Repost feeds are no longer collected: their adverts could not be verified with the employer.
DELETE FROM "JobOpening" WHERE "source" IN ('arbeitnow', 'remoteok');
DELETE FROM "JobBoard" WHERE "source" IN ('arbeitnow', 'remoteok');

-- Some employers leave parts of an address empty ("pune, , India") or put notes in it ("(do not use) Mumbai").
UPDATE "JobOpening"
SET "location" = trim(regexp_replace(regexp_replace("location", '\(do not use\)\s*', '', 'gi'), '(\s*,)+\s*(,|$)', '\2', 'g'), ' ,'),
    "allLocations" = trim(regexp_replace(regexp_replace("allLocations", '\(do not use\)\s*', '', 'gi'), '(\s*,)+\s*(,|$)', '\2', 'g'), ' ,')
WHERE "location" ~* '\(do not use\)|,\s*,|^\s*,|,\s*$' OR "allLocations" ~* '\(do not use\)|,\s*,|^\s*,|,\s*$';
