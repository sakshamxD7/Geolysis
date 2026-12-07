import { useEffect } from 'react';
import { BottomDock } from './components/BottomDock';
import { Header } from './components/Header';
import { InsightsPanel } from './components/InsightsPanel';
import { LeftRail } from './components/LeftRail';
import { MapStage } from './components/MapStage';
import { useGeolysisStore } from './store/useGeolysisStore';

export function App() {
  const {
    init,
    loading,
    dockCollapsed,
    tourActive,
    stepTour,
    endTour,
    selectParcel,
  } = useGeolysisStore();

  useEffect(() => {
    void init();
  }, [init]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const activeTag = document.activeElement?.tagName;
      if (activeTag === 'INPUT' || activeTag === 'TEXTAREA') return;
      if (e.key === 'Escape') {
        if (tourActive) endTour();
        else void selectParcel(null);
      } else if (tourActive && e.key === 'ArrowRight') {
        stepTour(1);
      } else if (tourActive && e.key === 'ArrowLeft') {
        stepTour(-1);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [tourActive, stepTour, endTour, selectParcel]);

  return (
    <div id="app" className={`app-grid ${dockCollapsed ? 'dockmin' : ''}`}>
      <Header />
      <LeftRail />
      <MapStage />
      <BottomDock />
      <InsightsPanel />
      {loading && (
        <div className="fixed inset-0 z-50 bg-[#05080e]/90 flex items-center justify-center">
          <div className="glass px-6 py-4 flex items-center gap-3">
            <span className="spinner-ring" />
            <span className="mono text-[12px] text-[#a9c4ff]">
              Loading Geolysis GeoAI parcel layer…
            </span>
          </div>
        </div>
      )}
    </div>
  );
}

export default App;
