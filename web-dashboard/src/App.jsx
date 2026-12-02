import React, { useCallback, useEffect, useState } from 'react';
import {
  ShieldAlert,
  Map as MapIcon,
  Cpu,
  Users,
  History,
  Settings,
  LogOut,
  Eye,
} from 'lucide-react';
import { apiFetch } from './utils/api';
import { alertNotifier } from './utils/alertAudio';
import { LoginView } from './components/LoginView';
import { PrivacyView } from './components/PrivacyView';
import { LiveConsole } from './components/LiveConsole';
import { DevicesView } from './components/DevicesView';
import { StudentsView } from './components/StudentsView';
import { AlertHistoryView } from './components/AlertHistoryView';
import { AdminSettingsView } from './components/AdminSettingsView';

export function App() {
  const [user, setUser] = useState(null);
  const [authChecked, setAuthChecked] = useState(false);
  const [showPublicPrivacy, setShowPublicPrivacy] = useState(false);

  const [tab, setTab] = useState('console');
  const [devices, setDevices] = useState([]);
  const [activeAlerts, setActiveAlerts] = useState([]);
  const [students, setStudents] = useState([]);
  const [selectedAlertId, setSelectedAlertId] = useState(null);

  const refreshData = useCallback(async () => {
    if (!user) return;
    try {
      const [consoleData, studentsData] = await Promise.all([
        apiFetch('/api/console'),
        apiFetch('/api/students'),
      ]);
      setDevices(consoleData.devices || []);
      const nextAlerts = consoleData.activeAlerts || [];
      setActiveAlerts(nextAlerts);
      setStudents(studentsData.students || []);
      alertNotifier.syncActiveAlerts(nextAlerts);
    } catch (err) {
      if (err.status === 401) {
        setUser(null);
      }
    }
  }, [user]);

  useEffect(() => {
    apiFetch('/api/auth/me')
      .then((res) => setUser(res.user))
      .catch(() => setUser(null))
      .finally(() => setAuthChecked(true));
  }, []);

  useEffect(() => {
    if (!user) {
      alertNotifier.stopSound();
      return;
    }

    refreshData();

    const es = new EventSource('/api/stream', { withCredentials: true });
    const handleStreamEvent = () => {
      refreshData();
    };
    es.addEventListener('alert_created', handleStreamEvent);
    es.addEventListener('alert_updated', handleStreamEvent);
    es.addEventListener('device_updated', handleStreamEvent);

    // Refresh periodic offline state every 30s even if no packets arrive
    const periodic = setInterval(refreshData, 30000);

    return () => {
      es.close();
      clearInterval(periodic);
      alertNotifier.stopSound();
    };
  }, [user, refreshData]);

  async function handleLogout() {
    try {
      await apiFetch('/api/auth/logout', { method: 'POST' });
    } catch {
      // ignore
    }
    alertNotifier.stopSound();
    setUser(null);
    setTab('console');
    setSelectedAlertId(null);
  }

  if (!authChecked) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-950 text-slate-400 text-sm">
        Initializing console...
      </div>
    );
  }

  if (!user) {
    if (showPublicPrivacy) {
      return (
        <div className="min-h-screen bg-slate-950">
          <PrivacyView onBack={() => setShowPublicPrivacy(false)} />
        </div>
      );
    }
    return (
      <LoginView
        onLoginSuccess={(u) => {
          alertNotifier.unlockAudio();
          setUser(u);
          setTab('console');
        }}
        onOpenPrivacy={() => setShowPublicPrivacy(true)}
      />
    );
  }

  const navItems = [
    { id: 'console', label: 'Live Console', icon: MapIcon },
    { id: 'devices', label: 'Devices', icon: Cpu },
    { id: 'students', label: 'Students & Contacts', icon: Users },
    { id: 'history', label: 'Alert History', icon: History },
    ...(user.role === 'admin' ? [{ id: 'admin', label: 'Admin & Audit', icon: Settings }] : []),
    { id: 'privacy', label: 'Privacy Notice', icon: Eye },
  ];

  const unackedCount = activeAlerts.filter((a) => a.status === 'ACTIVE').length;

  return (
    <div className="min-h-screen flex flex-col bg-slate-950 text-slate-100">
      {/* Top Navigation */}
      <header className="border-b border-slate-800 bg-slate-900/90 backdrop-blur sticky top-0 z-50">
        <div className="max-w-[1600px] mx-auto px-4 h-14 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <div
              className={`h-8 w-8 rounded-lg flex items-center justify-center ${
                unackedCount > 0
                  ? 'bg-red-500 text-white animate-pulse'
                  : 'bg-sky-500/15 text-sky-400 border border-sky-500/30'
              }`}
            >
              <ShieldAlert className="w-4 h-4" />
            </div>
            <div className="hidden sm:block">
              <div className="text-sm font-bold leading-tight">Student Safety Console</div>
              <div className="text-[11px] text-slate-400 leading-tight">
                {user.role === 'parent' ? 'Parent / Guardian Portal' : 'Campus Safety & Response'}
              </div>
            </div>
          </div>

          <nav className="flex items-center gap-1 overflow-x-auto">
            {navItems.map((item) => {
              const Icon = item.icon;
              const active = tab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setTab(item.id)}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium whitespace-nowrap transition cursor-pointer ${
                    active
                      ? 'bg-sky-600 text-white'
                      : 'text-slate-300 hover:text-white hover:bg-slate-800'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" />
                  {item.label}
                  {item.id === 'console' && unackedCount > 0 && (
                    <span className="ml-1 px-1.5 py-0.2 rounded-full bg-red-500 text-white text-[10px] font-bold">
                      {unackedCount}
                    </span>
                  )}
                </button>
              );
            })}
          </nav>

          <div className="flex items-center gap-3">
            <div className="hidden md:block text-right">
              <div className="text-xs font-semibold text-slate-200">{user.name}</div>
              <div className="text-[10px] uppercase tracking-wider text-sky-400">{user.role}</div>
            </div>
            <button
              type="button"
              onClick={handleLogout}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-slate-700 hover:bg-slate-800 text-xs text-slate-300 cursor-pointer"
            >
              <LogOut className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Sign Out</span>
            </button>
          </div>
        </div>
      </header>

      {/* Main Content */}
      <main className="flex-1 max-w-[1600px] w-full mx-auto p-4">
        {tab === 'console' && (
          <LiveConsole
            devices={devices}
            activeAlerts={activeAlerts}
            userRole={user.role}
            selectedAlertId={selectedAlertId}
            onSelectAlert={setSelectedAlertId}
            onRefresh={refreshData}
          />
        )}
        {tab === 'devices' && (
          <DevicesView
            devices={devices}
            students={students}
            userRole={user.role}
            onRefresh={refreshData}
          />
        )}
        {tab === 'students' && (
          <StudentsView
            students={students}
            devices={devices}
            userRole={user.role}
            onRefresh={refreshData}
          />
        )}
        {tab === 'history' && (
          <AlertHistoryView
            students={students}
            devices={devices}
            onInspectAlert={(alert) => {
              setSelectedAlertId(alert.id);
              setTab('console');
            }}
          />
        )}
        {tab === 'admin' && user.role === 'admin' && (
          <AdminSettingsView students={students} />
        )}
        {tab === 'privacy' && <PrivacyView />}
      </main>
    </div>
  );
}

export default App;
