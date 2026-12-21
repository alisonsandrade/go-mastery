import { useState } from 'react';
import { ArrowLeft } from 'lucide-react';
import { ROADMAP } from './data/roadmap';
import type { LessonMeta, ModuleMeta } from './types/course';
import { useProgress } from './hooks/useProgress';
import { Header } from './components/layout/Header';
import { Sidebar } from './components/layout/Sidebar';
import { WelcomeView } from './components/layout/WelcomeView';
import { ScrollToTopButton } from './components/layout/ScrollToTopButton';
import { MarkdownViewer } from './components/lesson/MarkdownViewer';
import { LessonControls } from './components/lesson/LessonControls';
import { LessonNavigation } from './components/lesson/LessonNavigation';
import { NotesDrawer } from './components/lesson/NotesDrawer';
import { SyncModal } from './components/sync/SyncModal';

export function App() {
  const [activeLesson, setActiveLesson] = useState<LessonMeta | null>(null);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [syncOpen, setSyncOpen] = useState(false);
  const [notesOpen, setNotesOpen] = useState(false);

  const {
    payload,
    stats,
    gistConfig,
    syncing,
    updateLesson,
    replacePayload,
    setGistConfig,
    pushToGist,
    pullFromGist,
  } = useProgress();

  const selectLesson = (lesson: LessonMeta) => {
    setActiveLesson(lesson);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleStart = () => {
    // Leva para a primeira aula ainda não concluída (ou para a Aula 1)
    const allLessons = ROADMAP.flatMap((m) => m.lessons);
    const nextPending = allLessons.find(
      (l) => payload.progress[l.id]?.status !== 'completed'
    );
    selectLesson(nextPending ?? allLessons[0]);
  };

  const handleSelectModule = (mod: ModuleMeta) => {
    if (mod.lessons.length > 0) {
      selectLesson(mod.lessons[0]);
    }
  };

  const allLessons = ROADMAP.flatMap((module) => module.lessons);
  const activeLessonIndex = activeLesson
    ? allLessons.findIndex((lesson) => lesson.id === activeLesson.id)
    : -1;
  const previousLesson =
    activeLessonIndex > 0 ? allLessons[activeLessonIndex - 1] : null;
  const nextLesson =
    activeLessonIndex >= 0 && activeLessonIndex < allLessons.length - 1
      ? allLessons[activeLessonIndex + 1]
      : null;

  return (
    <div className="flex min-h-screen flex-col bg-slate-950 text-slate-100">
      <Header
        completed={stats.completed}
        total={stats.total}
        percent={stats.percent}
        showNotesButton={activeLesson !== null}
        onGoHome={() => {
          setActiveLesson(null);
          setNotesOpen(false);
          window.scrollTo({ top: 0, behavior: 'smooth' });
        }}
        onOpenSync={() => setSyncOpen(true)}
        onOpenNotes={() => setNotesOpen(true)}
        onToggleSidebar={() => setSidebarOpen(true)}
      />

      <div className="flex flex-1">
        <Sidebar
          modules={ROADMAP}
          activeLessonId={activeLesson?.id ?? ''}
          progressMap={payload.progress}
          isOpen={sidebarOpen}
          onClose={() => setSidebarOpen(false)}
          onSelectLesson={selectLesson}
        />

        <main className="flex-1 overflow-y-auto px-4 py-8 lg:px-10">
          {activeLesson ? (
            <div className="mx-auto max-w-4xl">
              <button
                onClick={() => {
                  setActiveLesson(null);
                  setNotesOpen(false);
                }}
                className="mb-4 inline-flex items-center gap-1.5 text-xs font-medium text-slate-400 transition hover:text-sky-400"
              >
                <ArrowLeft className="h-3.5 w-3.5" />
                Voltar para o início
              </button>

              <div className="mb-6">
                <p className="text-xs font-medium uppercase tracking-wider text-sky-400">
                  ~{activeLesson.estimatedMinutes} min de estudo
                </p>
                <h2 className="mt-1 text-2xl font-bold text-white sm:text-3xl">
                  {activeLesson.title}
                </h2>
                <p className="mt-1 text-sm text-slate-400">
                  {activeLesson.description}
                </p>
              </div>

              <MarkdownViewer mdPath={activeLesson.mdPath} />

              <LessonControls
                lessonId={activeLesson.id}
                progress={payload.progress[activeLesson.id]}
                onChange={updateLesson}
              />

              <LessonNavigation
                previousLesson={previousLesson}
                nextLesson={nextLesson}
                onSelectLesson={selectLesson}
              />
            </div>
          ) : (
            <WelcomeView
              modules={ROADMAP}
              completed={stats.completed}
              total={stats.total}
              percent={stats.percent}
              onStart={handleStart}
              onOpenSync={() => setSyncOpen(true)}
              onSelectModuleFirstLesson={handleSelectModule}
            />
          )}
        </main>
      </div>

      <ScrollToTopButton />

      {activeLesson && (
        <NotesDrawer
          isOpen={notesOpen}
          lessonId={activeLesson.id}
          lessonTitle={activeLesson.title}
          progress={payload.progress[activeLesson.id]}
          onClose={() => setNotesOpen(false)}
          onChange={updateLesson}
        />
      )}

      {syncOpen && (
        <SyncModal
          isOpen
          payload={payload}
          gistConfig={gistConfig}
          syncing={syncing}
          onClose={() => setSyncOpen(false)}
          onImport={replacePayload}
          onSaveGistConfig={setGistConfig}
          onPushGist={pushToGist}
          onPullGist={pullFromGist}
        />
      )}
    </div>
  );
}

export default App;
