export interface EnvironmentArtworkPromptInput {
  environmentType: string;
  sceneTitle: string;
  actionSummary?: string;
  backgroundDescription?: string;
  timeOfDay: string;
  weather: string;
}

/**
 * Build a consistent, production-oriented prompt for a standalone 2D scene
 * background. Character identity is deliberately excluded; characters are
 * rendered by the separate rig pipeline.
 */
export function buildEnvironmentArtworkPrompt(input: EnvironmentArtworkPromptInput): string {
  const sceneDescription = input.backgroundDescription || input.sceneTitle;
  const storyAction = input.actionSummary || sceneDescription || input.sceneTitle;
  return [
    'Cinematic highly detailed 2D animated film background, hand-painted layered environment art',
    `Setting: ${input.environmentType}`,
    `Scene: ${input.sceneTitle}`,
    `Story action: ${storyAction}`,
    `Visual description: ${sceneDescription}`,
    `Time: ${input.timeOfDay}; weather: ${input.weather}`,
    'Authentic Bangladeshi visual details where the setting is local: region-appropriate architecture, vegetation, materials and everyday objects; rich natural textures, layered foreground/midground/background, atmospheric perspective, cinematic composition, readable silhouettes, coherent lighting, no characters, no lettering, no logo, no watermark, strictly 2D animation background, not 3D, not photorealistic',
  ].join('. ').slice(0, 11_500);
}
