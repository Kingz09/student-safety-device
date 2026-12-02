import React, { useEffect, useState } from 'react';
import { ShieldCheck, Clock, Users, Database, ArrowLeft } from 'lucide-react';
import { apiFetch } from '../utils/api';

export function PrivacyView({ onBack }) {
  const [policy, setPolicy] = useState(null);
  const [error, setError] = useState('');

  useEffect(() => {
    apiFetch('/api/privacy-notice')
      .then(setPolicy)
      .catch((err) => setError(err.message));
  }, []);

  return (
    <div className="max-w-3xl mx-auto p-6 space-y-6">
      {onBack && (
        <button
          type="button"
          onClick={onBack}
          className="inline-flex items-center gap-2 text-xs font-medium text-sky-400 hover:text-sky-300 cursor-pointer"
        >
          <ArrowLeft className="w-4 h-4" />
          Back
        </button>
      )}

      <div className="bg-slate-900 border border-slate-800 rounded-2xl p-6 space-y-6">
        <div className="flex items-center gap-3">
          <div className="h-10 w-10 rounded-xl bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center text-emerald-400">
            <ShieldCheck className="w-5 h-5" />
          </div>
          <div>
            <h2 className="text-lg font-bold text-slate-100">Location &amp; Safety Data Privacy Notice</h2>
            <p className="text-xs text-slate-400">
              How student wearable telemetry, panic alerts, and emergency contacts are handled.
            </p>
          </div>
        </div>

        {error && (
          <div className="text-xs text-red-300 bg-red-500/10 border border-red-500/30 rounded-lg p-3">
            {error}
          </div>
        )}

        <div className="grid gap-4 sm:grid-cols-2">
          <div className="bg-slate-950/70 border border-slate-800 rounded-xl p-4">
            <div className="flex items-center gap-2 text-sm font-semibold text-slate-200 mb-2">
              <Clock className="w-4 h-4 text-sky-400" />
              Retention Period
            </div>
            <p className="text-xs text-slate-300 leading-relaxed">
              Location history records are retained for{' '}
              <span className="font-bold text-white">
                {policy ? `${policy.retentionDays} days` : '30 days (default)'}
              </span>{' '}
              and are automatically purged once older than the configured retention window.
            </p>
          </div>

          <div className="bg-slate-950/70 border border-slate-800 rounded-xl p-4">
            <div className="flex items-center gap-2 text-sm font-semibold text-slate-200 mb-2">
              <Database className="w-4 h-4 text-emerald-400" />
              Privacy Safeguards
            </div>
            <p className="text-xs text-slate-300 leading-relaxed">
              Full phone numbers and precise coordinates are excluded from server logs. Phone numbers
              are masked (e.g. <span className="font-mono text-slate-200">***4821</span>) for roles
              that do not manage contacts, and every login or location lookup is recorded in the audit log.
            </p>
          </div>
        </div>

        <div className="space-y-3">
          <h3 className="text-sm font-semibold text-slate-200 flex items-center gap-2">
            <Database className="w-4 h-4 text-amber-400" />
            What Data Is Collected
          </h3>
          <ul className="list-disc pl-5 space-y-1.5 text-xs text-slate-300">
            {(policy?.dataCollected || [
              'GPS latitude, longitude, and fix status sent with panic alerts and device telemetry.',
              'Device battery level, GSM signal strength (CSQ), firmware version, and heartbeat timestamps.',
              'SMS delivery status metadata and masked phone suffixes.',
              'Incident workflow updates, staff notes, and access audit logs.',
            ]).map((item, i) => (
              <li key={i}>{item}</li>
            ))}
          </ul>
        </div>

        <div className="space-y-3">
          <h3 className="text-sm font-semibold text-slate-200 flex items-center gap-2">
            <Users className="w-4 h-4 text-purple-400" />
            Who Can See This Data
          </h3>
          <ul className="list-disc pl-5 space-y-1.5 text-xs text-slate-300">
            {(policy?.accessControl || [
              'Administrators: full system management, students, devices, contacts, retention settings, and audit logs.',
              'Security Staff: live device locations, panic alerts, response notes, and masked contact delivery results.',
              'Parents / Guardians: strictly scoped to their own linked child(ren) only.',
            ]).map((item, i) => (
              <li key={i}>{item}</li>
            ))}
          </ul>
        </div>
      </div>
    </div>
  );
}
