/** Se usa si el usuario no guardó su propio prompt de topical map en Ajustes. */
export const DEFAULT_TOPICAL_PROMPT = `Eres un estratega de contenido de YouTube. Construye un topical map del sector "{sector}" para un canal en {idioma}.
Semilla / nicho (opcional): {semilla}

Devuelve {n} queries de búsqueda que la gente escribe en YouTube dentro de este sector, cubriendo subtemas distintos (pilares, problemas, comparativas, tutoriales, tendencias). Cada query debe ser corta (2-7 palabras), en {idioma}, y sonar como una búsqueda real, no como un título.`;
