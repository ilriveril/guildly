'use client';

import type { ImageSegmenter } from '@mediapipe/tasks-vision';

let segmenterPromise: Promise<ImageSegmenter> | null = null;

/**
 * Lazily loads @mediapipe/tasks-vision and initializes a singleton ImageSegmenter
 * backed by self-hosted WASM and selfie_segmenter_landscape.tflite.
 */
export function getSharedSegmenter(): Promise<ImageSegmenter> {
  if (typeof window === 'undefined') {
    return Promise.reject(new Error('ImageSegmenter can only run in the browser.'));
  }

  if (!segmenterPromise) {
    segmenterPromise = (async () => {
      const { FilesetResolver, ImageSegmenter: MediaPipeImageSegmenter } = await import(
        '@mediapipe/tasks-vision'
      );

      const vision = await FilesetResolver.forVisionTasks('/mediapipe/wasm');
      const modelAssetPath = '/mediapipe/models/selfie_segmenter_landscape.tflite';

      try {
        return await MediaPipeImageSegmenter.createFromOptions(vision, {
          baseOptions: {
            modelAssetPath,
            delegate: 'GPU',
          },
          runningMode: 'VIDEO',
          outputCategoryMask: false,
          outputConfidenceMasks: true,
        });
      } catch {
        // Fallback to CPU delegate if WebGL delegate fails on older GPUs
        return await MediaPipeImageSegmenter.createFromOptions(vision, {
          baseOptions: {
            modelAssetPath,
            delegate: 'CPU',
          },
          runningMode: 'VIDEO',
          outputCategoryMask: false,
          outputConfidenceMasks: true,
        });
      }
    })().catch((err) => {
      segmenterPromise = null;
      throw err;
    });
  }

  return segmenterPromise;
}
