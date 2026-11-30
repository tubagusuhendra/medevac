/** API role codes are English; UI labels are Indonesian (CLAUDE.md rule 14, TECHNICAL.md §4). */
export const ROLE_LABEL: Record<string, string> = {
  SITE_MEDIC: 'Site Medic',
  ALARM_CENTER: 'Alarm Center',
  DOCTOR: 'Dokter',
  PJ_KLINIK: 'PJ Klinik',
  ADMIN: 'Admin Sistem',
  VIEWER: 'Viewer Pertamina',
}

export const roleLabel = (code: string): string => ROLE_LABEL[code] ?? code

