-- Reglas v3: la clase sale solo del tamaño del canal (emergente, pequeño, mediano, grande);
-- "nuevo" y "éxitos sueltos" pasan a ser etiquetas que se suman a la clase.
ALTER TABLE outliers ADD COLUMN tags TEXT NOT NULL DEFAULT '';

-- Umbrales que desaparecen
UPDATE workspaces SET settings = json_remove(settings, '$.thresholds.newMinMedianPerSub', '$.thresholds.midMinAgeMonths')
  WHERE json_extract(settings, '$.thresholds') IS NOT NULL;

-- Radar: clase por tamaño según los subs actuales (los que tengan outliers válidos se re-etiquetan al reclasificar)
UPDATE watched_channels SET cls = (
  SELECT CASE
    WHEN c.subs < 1000 THEN 'emergente'
    WHEN c.subs <= 20000 THEN 'pequeno'
    WHEN c.subs <= 50000 THEN 'mediano'
    ELSE 'grande' END
  FROM channels c WHERE c.id = watched_channels.channel_id)
  WHERE EXISTS (SELECT 1 FROM channels c WHERE c.id = watched_channels.channel_id);
UPDATE pending SET cls = CASE cls WHEN 'consolidado' THEN 'grande' WHEN 'consolidado_mediano' THEN 'mediano'
  WHEN 'nuevo_monetizado' THEN 'pequeno' WHEN 'exitos_sueltos' THEN 'pequeno' ELSE cls END;

-- Reclasificación de todo lo guardado (la procesa el cron)
UPDATE outliers SET needs_reclass = 1;
INSERT INTO jobs (workspace_id, type, payload, status, run_after, attempts, created_at, updated_at)
  SELECT id, 'reclassify', '{}', 'queued', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), 0,
         strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
  FROM workspaces WHERE id IN (SELECT DISTINCT workspace_id FROM outliers)
    AND NOT EXISTS (SELECT 1 FROM jobs j WHERE j.type = 'reclassify' AND j.status IN ('queued', 'running') AND j.workspace_id = workspaces.id);
