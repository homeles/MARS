import React from 'react';
import { Routes, Route } from 'react-router-dom';
import Navbar from './components/Navbar';
import { Dashboard } from './pages/Dashboard';
import MigrationDetails from './pages/MigrationDetails';
import NotFound from './pages/NotFound';
import Settings from './pages/Settings';
import Reporting from './pages/Reporting';

export const App: React.FC = () => {
  return (
    <div className="min-h-screen bg-canvas">
      <Navbar />
      <main className="mx-auto max-w-7xl px-4 py-6 sm:px-6 sm:py-8">
        <Routes>
          <Route path="/" element={<Dashboard />} />
          <Route path="/dashboard" element={<Dashboard />} />
          <Route path="/migrations/:id" element={<MigrationDetails />} />
          <Route path="/settings" element={<Settings />} />
          <Route path="/reporting" element={<Reporting />} />
          <Route path="*" element={<NotFound />} />
        </Routes>
      </main>
    </div>
  );
};

export default App;
