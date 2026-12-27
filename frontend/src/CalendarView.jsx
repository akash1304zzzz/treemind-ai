import React, { useState, useMemo } from 'react';
import { ChevronLeft, ChevronRight, Calendar as CalendarIcon } from 'lucide-react';

export default function CalendarView({ notes, selectedDate, onSelectDate }) {
  const [currentDate, setCurrentDate] = useState(new Date());

  const currentMonth = currentDate.getMonth();
  const currentYear = currentDate.getFullYear();

  const notesByDate = useMemo(() => {
    const map = {};
    notes.forEach((note) => {
      if (!note.dateProcessed) return;
      const dateObj = new Date(note.dateProcessed);
      if (Number.isNaN(dateObj.getTime())) return;
      const dateString = `${dateObj.getFullYear()}-${String(dateObj.getMonth() + 1).padStart(2, '0')}-${String(dateObj.getDate()).padStart(2, '0')}`;
      if (!map[dateString]) map[dateString] = [];
      map[dateString].push(note);
    });
    return map;
  }, [notes]);

  const daysInMonth = new Date(currentYear, currentMonth + 1, 0).getDate();
  const firstDayOfMonth = new Date(currentYear, currentMonth, 1).getDay();

  const prevMonth = () => setCurrentDate(new Date(currentYear, currentMonth - 1, 1));
  const nextMonth = () => setCurrentDate(new Date(currentYear, currentMonth + 1, 1));

  const monthNames = [
    'January', 'February', 'March', 'April', 'May', 'June',
    'July', 'August', 'September', 'October', 'November', 'December',
  ];

  const todayStr = (() => {
    const now = new Date();
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  })();

  const renderDays = () => {
    const blanks = [];
    for (let i = 0; i < firstDayOfMonth; i++) {
      blanks.push(<div key={`blank-${i}`} className="calendar-day empty" />);
    }

    const days = [];
    for (let d = 1; d <= daysInMonth; d++) {
      const dateString = `${currentYear}-${String(currentMonth + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
      const dayNotes = notesByDate[dateString] || [];
      const hasNotes = dayNotes.length > 0;
      const isSelected = selectedDate === dateString;
      const isToday = dateString === todayStr;

      days.push(
        <button
          type="button"
          key={d}
          className={`calendar-day ${hasNotes ? 'has-notes' : ''} ${isSelected ? 'selected' : ''} ${isToday ? 'today' : ''}`}
          onClick={() => onSelectDate(isSelected ? null : dateString)}
        >
          <span className="calendar-day-num">{d}</span>
          {hasNotes && (
            <span className="calendar-day-meta">
              <span className="calendar-day-dot" />
              {dayNotes.length > 1 && <span className="calendar-day-count">{dayNotes.length}</span>}
            </span>
          )}
        </button>
      );
    }

    return [...blanks, ...days];
  };

  return (
    <div className="calendar-card glass-panel">
      <div className="calendar-header">
        <button
          type="button"
          className="calendar-nav-btn"
          onClick={prevMonth}
          aria-label="Previous month"
        >
          <ChevronLeft size={18} />
        </button>
        <h3 className="calendar-title">
          <CalendarIcon size={16} color="var(--accent-primary)" />
          <span>{monthNames[currentMonth]} {currentYear}</span>
        </h3>
        <button
          type="button"
          className="calendar-nav-btn"
          onClick={nextMonth}
          aria-label="Next month"
        >
          <ChevronRight size={18} />
        </button>
      </div>

      <div className="calendar-weekdays">
        {['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((day) => (
          <div key={day} className="calendar-weekday">{day}</div>
        ))}
      </div>

      <div className="calendar-grid">
        {renderDays()}
      </div>
    </div>
  );
}
