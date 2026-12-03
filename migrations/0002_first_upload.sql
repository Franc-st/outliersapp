-- Reglas de clasificación v2.1: cuatro clases, línea base mínima y antigüedad por primer video.

-- Fecha del primer video del canal: mide cuánto lleva publicando (clase "nuevo monetizado").
-- Puede ser una cota: si el canal tiene muchos videos, basta con saber que su primer video supera el límite de meses.
ALTER TABLE channels ADD COLUMN first_upload_at TEXT;

-- Outliers que dejan de cumplir las reglas: se ocultan, no se borran.
ALTER TABLE outliers ADD COLUMN discarded INTEGER NOT NULL DEFAULT 0;
ALTER TABLE outliers ADD COLUMN discard_reason TEXT;
ALTER TABLE outliers ADD COLUMN needs_reclass INTEGER NOT NULL DEFAULT 0;
UPDATE outliers SET needs_reclass = 1;

-- Umbrales guardados con los valores por defecto anteriores pasan a los nuevos
UPDATE workspaces SET settings = json_set(settings, '$.thresholds.emergentMinViews', 100000)
  WHERE json_extract(settings, '$.thresholds.emergentMinViews') = 200000;
UPDATE workspaces SET settings = json_set(settings, '$.thresholds.newMaxAgeMonths', 6)
  WHERE json_extract(settings, '$.thresholds.newMaxAgeMonths') = 12;
UPDATE workspaces SET settings = json_remove(settings, '$.thresholds.consolidatedMinViewsPerSub')
  WHERE json_extract(settings, '$.thresholds.consolidatedMinViewsPerSub') IS NOT NULL;

-- Reclasificación única de lo ya guardado (la procesa el cron)
INSERT INTO jobs (workspace_id, type, payload, status, run_after, attempts, created_at, updated_at)
  SELECT id, 'reclassify', '{}', 'queued', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), 0,
         strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
  FROM workspaces WHERE id IN (SELECT DISTINCT workspace_id FROM outliers);
