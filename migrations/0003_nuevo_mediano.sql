-- Reglas v2.3: nuevo monetizado hasta 20.000 subs (con media > subs) y consolidado mediano de 20.000 a 50.000 con más de 3 meses.
-- El tope anterior de 50.000 pasa a midMaxSubs; los umbrales con el valor por defecto anterior pasan a los nuevos.
UPDATE workspaces SET settings = json_set(settings, '$.thresholds.midMaxSubs', json_extract(settings, '$.thresholds.newMaxSubs'))
  WHERE json_extract(settings, '$.thresholds.newMaxSubs') IS NOT NULL AND json_extract(settings, '$.thresholds.midMaxSubs') IS NULL;
UPDATE workspaces SET settings = json_set(settings, '$.thresholds.newMaxSubs', 20000)
  WHERE json_extract(settings, '$.thresholds.newMaxSubs') = 50000;

-- Reclasificación de todo lo guardado (la procesa el cron)
UPDATE outliers SET needs_reclass = 1;
INSERT INTO jobs (workspace_id, type, payload, status, run_after, attempts, created_at, updated_at)
  SELECT id, 'reclassify', '{}', 'queued', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), 0,
         strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
  FROM workspaces WHERE id IN (SELECT DISTINCT workspace_id FROM outliers)
    AND NOT EXISTS (SELECT 1 FROM jobs j WHERE j.type = 'reclassify' AND j.status IN ('queued', 'running') AND j.workspace_id = workspaces.id);
