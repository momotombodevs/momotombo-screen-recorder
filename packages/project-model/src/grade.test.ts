import { describe, expect, it } from 'vitest';
import { GRADE_PRESETS, NEUTRAL_GRADE, activeGrade, createProject, gradeOf, parseProject, serializeProject, setStyle } from './index';

describe('colour settings', () => {
  it('leave a project without them, or with neutral ones, as it is', () => {
    const p = createProject('p');
    expect(activeGrade(p, 'screen')).toBeNull();
    expect(activeGrade(setStyle(p, { color: { screen: NEUTRAL_GRADE } }), 'screen')).toBeNull();
    expect(parseProject(JSON.parse(serializeProject(p))).style.color).toBeUndefined();
  });

  it('are complete when only one was set, and separate for the camera', () => {
    const p = setStyle(createProject('p'), { color: { screen: { exposure: 0.5 } } });
    expect(activeGrade(p, 'screen')).toEqual({ ...NEUTRAL_GRADE, exposure: 0.5 });
    expect(activeGrade(p, 'camera')).toBeNull();
    expect(gradeOf(parseProject(JSON.parse(serializeProject(p))), 'screen').exposure).toBe(0.5);
  });

  it('are refused out of range or with an unknown name', () => {
    const saved = JSON.parse(serializeProject(setStyle(createProject('p'), { color: { camera: GRADE_PRESETS.cinema } })));
    saved.style.color.camera.contrast = 3;
    expect(() => parseProject(saved)).toThrow(/contrast/);
    saved.style.color.camera = { tint: 1 };
    expect(() => parseProject(saved)).toThrow(/tint/);
  });
});
