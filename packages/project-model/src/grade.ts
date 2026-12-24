import type { Grade, Project } from './types';

export const NEUTRAL_GRADE: Grade = { exposure: 0, contrast: 0, saturation: 0, temperature: 0 };
export const GRADE_LIMITS: Record<keyof Grade, { min: number; max: number }> = {
  exposure: { min: -2, max: 2 },
  contrast: { min: -1, max: 1 },
  saturation: { min: -1, max: 1 },
  temperature: { min: -1, max: 1 },
};

/** Starting points. A project keeps only the numbers. */
export const GRADE_PRESETS = {
  none: NEUTRAL_GRADE,
  cinema: { exposure: -0.1, contrast: 0.4, saturation: -0.15, temperature: 0.15 },
  warm: { exposure: 0, contrast: 0.1, saturation: 0.1, temperature: 0.45 },
  cold: { exposure: 0, contrast: 0.1, saturation: -0.05, temperature: -0.45 },
  mono: { exposure: 0, contrast: 0.25, saturation: -1, temperature: 0 },
} as const satisfies Record<string, Grade>;

/** The colour settings of the recording or the camera, complete. */
export function gradeOf(project: Project, source: 'screen' | 'camera'): Grade {
  return { ...NEUTRAL_GRADE, ...project.style.color?.[source] };
}

/** What to draw with: null leaves the picture exactly as it is. */
export function activeGrade(project: Project, source: 'screen' | 'camera'): Grade | null {
  const grade = gradeOf(project, source);
  return Object.values(grade).some((v) => v !== 0) ? grade : null;
}
