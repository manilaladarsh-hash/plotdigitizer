import { useEffect } from 'react';
import { StudioWorkspace } from './components/studio/StudioWorkspace.tsx';
import { useStudioStore } from './store/studioStore.ts';

export function App() {
  const theme = useStudioStore((s) => s.theme);
  const title = useStudioStore((s) => s.project.title);
  const hasImage = useStudioStore((s) => Boolean(s.project.imageDataUrl));

  // Sync data-theme attribute on <html> with Zustand studio store
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);

  // Keep browser tab title crisp and reflective of active figure
  useEffect(() => {
    document.title =
      hasImage && title.trim().length > 0
        ? `${title.trim()} | PlotDigitizer`
        : 'PlotDigitizer';
  }, [hasImage, title]);

  // App-First entry: both "/" and "/studio" mount directly into the spatial canvas
  return <StudioWorkspace />;
}

export default App;
