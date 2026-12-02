import React, { useState } from 'react';
import { UserPlus, Phone, Trash2, Link2 } from 'lucide-react';
import { apiFetch } from '../utils/api';

export function StudentsView({ students, devices, userRole, onRefresh }) {
  const isAdmin = userRole === 'admin';
  const [fullName, setFullName] = useState('');
  const [studentCode, setStudentCode] = useState('');
  const [grade, setGrade] = useState('');
  const [selectedDeviceId, setSelectedDeviceId] = useState('');
  const [error, setError] = useState('');

  const [contactForms, setContactForms] = useState({});

  async function handleCreateStudent(e) {
    e.preventDefault();
    setError('');
    try {
      await apiFetch('/api/students', {
        method: 'POST',
        body: JSON.stringify({
          fullName: fullName.trim(),
          studentCode: studentCode.trim(),
          grade: grade.trim(),
          deviceId: selectedDeviceId || null,
        }),
      });
      setFullName('');
      setStudentCode('');
      setGrade('');
      setSelectedDeviceId('');
      onRefresh();
    } catch (err) {
      setError(err.message);
    }
  }

  async function handleDeviceAssign(studentId, deviceId) {
    setError('');
    try {
      await apiFetch(`/api/students/${studentId}`, {
        method: 'PATCH',
        body: JSON.stringify({ deviceId: deviceId || null }),
      });
      onRefresh();
    } catch (err) {
      setError(err.message);
    }
  }

  function updateContactField(studentId, field, value) {
    setContactForms((prev) => ({
      ...prev,
      [studentId]: {
        name: '',
        relationship: '',
        phoneE164: '',
        ...(prev[studentId] || {}),
        [field]: value,
      },
    }));
  }

  async function handleAddContact(e, studentId) {
    e.preventDefault();
    setError('');
    const form = contactForms[studentId] || {};
    try {
      await apiFetch(`/api/students/${studentId}/contacts`, {
        method: 'POST',
        body: JSON.stringify({
          name: (form.name || '').trim(),
          relationship: (form.relationship || '').trim(),
          phoneE164: (form.phoneE164 || '').trim(),
          priority: 1,
        }),
      });
      setContactForms((prev) => ({
        ...prev,
        [studentId]: { name: '', relationship: '', phoneE164: '' },
      }));
      onRefresh();
    } catch (err) {
      setError(err.message);
    }
  }

  async function handleDeleteContact(studentId, contactId) {
    setError('');
    try {
      await apiFetch(`/api/students/${studentId}/contacts/${contactId}`, {
        method: 'DELETE',
      });
      onRefresh();
    } catch (err) {
      setError(err.message);
    }
  }

  return (
    <div className="space-y-5">
      <div>
        <h2 className="text-lg font-bold text-slate-100">Students &amp; Emergency Contacts</h2>
        <p className="text-xs text-slate-400">
          Each student can be linked to one safety device and up to 10 international (E.164) emergency
          contacts. Numbers are masked for roles that do not administer contacts.
        </p>
      </div>

      {error && (
        <div className="text-xs text-red-300 bg-red-500/10 border border-red-500/30 rounded-lg p-3">
          {error}
        </div>
      )}

      {isAdmin && (
        <form
          onSubmit={handleCreateStudent}
          className="bg-slate-900 border border-slate-800 rounded-xl p-4 grid gap-3 sm:grid-cols-5 items-end"
        >
          <div>
            <label className="block text-xs text-slate-300 mb-1">Full Name</label>
            <input
              type="text"
              required
              value={fullName}
              onChange={(e) => setFullName(e.target.value)}
              placeholder="Maya Patel"
              className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-xs text-slate-100"
            />
          </div>
          <div>
            <label className="block text-xs text-slate-300 mb-1">Student Code</label>
            <input
              type="text"
              required
              value={studentCode}
              onChange={(e) => setStudentCode(e.target.value)}
              placeholder="STU-1004"
              className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-xs text-slate-100"
            />
          </div>
          <div>
            <label className="block text-xs text-slate-300 mb-1">Grade / Class</label>
            <input
              type="text"
              value={grade}
              onChange={(e) => setGrade(e.target.value)}
              placeholder="Grade 6"
              className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-xs text-slate-100"
            />
          </div>
          <div>
            <label className="block text-xs text-slate-300 mb-1">Link Device</label>
            <select
              value={selectedDeviceId}
              onChange={(e) => setSelectedDeviceId(e.target.value)}
              className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-xs text-slate-100"
            >
              <option value="">None</option>
              {devices.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.id} {d.studentName ? `(currently ${d.studentName})` : '(unassigned)'}
                </option>
              ))}
            </select>
          </div>
          <button
            type="submit"
            className="inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-lg bg-sky-600 hover:bg-sky-500 text-xs font-semibold text-white cursor-pointer"
          >
            <UserPlus className="w-4 h-4" />
            Add Student
          </button>
        </form>
      )}

      <div className="grid gap-4 md:grid-cols-2">
        {students.map((student) => {
          const form = contactForms[student.id] || { name: '', relationship: '', phoneE164: '' };
          return (
            <div
              key={student.id}
              className="bg-slate-900 border border-slate-800 rounded-xl p-4 space-y-4"
            >
              <div className="flex items-start justify-between gap-3">
                <div>
                  <h3 className="text-sm font-bold text-white">{student.fullName}</h3>
                  <div className="text-xs text-slate-400">
                    {student.studentCode}
                    {student.grade ? ` · ${student.grade}` : ''}
                  </div>
                </div>
                <div className="text-right">
                  {isAdmin ? (
                    <div className="flex items-center gap-1.5">
                      <Link2 className="w-3.5 h-3.5 text-slate-400" />
                      <select
                        value={student.deviceId || ''}
                        onChange={(e) => handleDeviceAssign(student.id, e.target.value)}
                        className="bg-slate-950 border border-slate-700 rounded-lg px-2 py-1 text-xs text-slate-200"
                      >
                        <option value="">No device linked</option>
                        {devices.map((d) => (
                          <option key={d.id} value={d.id}>
                            {d.id}
                          </option>
                        ))}
                      </select>
                    </div>
                  ) : (
                    <span className="text-xs font-mono px-2 py-1 rounded bg-slate-950 border border-slate-800 text-slate-300">
                      {student.deviceId || 'No device'}
                    </span>
                  )}
                </div>
              </div>

              <div className="space-y-2">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-semibold text-slate-300 flex items-center gap-1.5">
                    <Phone className="w-3.5 h-3.5 text-sky-400" />
                    Emergency Contacts ({student.contacts.length}/10)
                  </span>
                </div>

                {student.contacts.length === 0 ? (
                  <p className="text-xs text-slate-500 italic">No emergency contacts configured.</p>
                ) : (
                  <div className="space-y-1.5">
                    {student.contacts.map((c) => (
                      <div
                        key={c.id}
                        className="flex items-center justify-between bg-slate-950/60 border border-slate-800 rounded-lg px-3 py-2 text-xs"
                      >
                        <div>
                          <span className="font-medium text-slate-200">{c.name}</span>
                          {c.relationship && (
                            <span className="text-slate-400 ml-1.5">({c.relationship})</span>
                          )}
                        </div>
                        <div className="flex items-center gap-3">
                          <span className="font-mono text-slate-300">
                            {c.phoneE164 || c.phoneMasked}
                          </span>
                          {isAdmin && (
                            <button
                              type="button"
                              onClick={() => handleDeleteContact(student.id, c.id)}
                              title="Remove contact"
                              className="text-slate-500 hover:text-red-400 cursor-pointer"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                )}

                {isAdmin && student.contacts.length < 10 && (
                  <form
                    onSubmit={(e) => handleAddContact(e, student.id)}
                    className="grid grid-cols-1 sm:grid-cols-4 gap-2 pt-2 border-t border-slate-800/80"
                  >
                    <input
                      type="text"
                      required
                      value={form.name}
                      onChange={(e) => updateContactField(student.id, 'name', e.target.value)}
                      placeholder="Contact name"
                      className="bg-slate-950 border border-slate-700 rounded-lg px-2.5 py-1.5 text-xs text-slate-100"
                    />
                    <input
                      type="text"
                      value={form.relationship}
                      onChange={(e) =>
                        updateContactField(student.id, 'relationship', e.target.value)
                      }
                      placeholder="Relation"
                      className="bg-slate-950 border border-slate-700 rounded-lg px-2.5 py-1.5 text-xs text-slate-100"
                    />
                    <input
                      type="text"
                      required
                      value={form.phoneE164}
                      onChange={(e) => updateContactField(student.id, 'phoneE164', e.target.value)}
                      placeholder="+15551234567"
                      className="bg-slate-950 border border-slate-700 rounded-lg px-2.5 py-1.5 text-xs font-mono text-slate-100"
                    />
                    <button
                      type="submit"
                      className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-xs font-semibold text-white cursor-pointer"
                    >
                      Add Contact
                    </button>
                  </form>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
