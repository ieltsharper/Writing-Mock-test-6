// Keeps a student's writing safe on this test page.
// - The text is saved in this browser while it is typed. After the page is closed or reloaded it
//   can be continued, sent or copied.
// - "Sending…" is shown until the server answers. A send that fails can be tried again or copied.
// Loaded after the page's own script: it wraps that script's functions and ihMail.
/* global CONFIG, answers, currentTask, studentName, studentEmail, isPracticeMode, isSubmitted,
   startTime, totalSeconds, timerInterval, violationCount, violationLog, startTest,
   showPracticeResults, sendEmailSubmission, saveCurrentAnswer, loadTask, startTimer,
   updateTimerDisplay, updateWordCount, requestFullscreen, showTestModeWarning */
(function () {
  'use strict';

  var KEY = 'essay-draft:' + location.pathname;
  var SEND_TIMEOUT = 45000;
  var running = false; // a test is on screen and being written
  var pending = null; // the message being sent
  var delivered = false;
  var inFlight = null;
  var realSend = window.ihMail;

  function byId(id) {
    return document.getElementById(id);
  }

  // No test is running yet, so leaving the name screen is not leaving a test. (Without this,
  // switching tabs there sent an empty test.)
  isSubmitted = true;

  // ---- the copy in this browser ----

  function read() {
    try {
      return JSON.parse(localStorage.getItem(KEY));
    } catch (e) {
      return null;
    }
  }

  function write(phase) {
    try {
      localStorage.setItem(
        KEY,
        JSON.stringify({
          phase: phase,
          name: studentName,
          email: studentEmail,
          practice: isPracticeMode,
          answers: answers,
          current: currentTask,
          startTime: startTime || null,
          violationCount: violationCount,
          violationLog: violationLog,
          pending: pending,
          savedAt: Date.now(),
        }),
      );
    } catch (e) {
      // Storage is full or blocked: the test itself still works.
    }
  }

  function saveDraft() {
    if (!running) return;
    saveCurrentAnswer();
    write('writing');
  }

  byId('answerTextarea').addEventListener('input', saveDraft);
  window.addEventListener('pagehide', saveDraft);
  setInterval(saveDraft, 5000);

  var originalStart = startTest;
  startTest = function () {
    isSubmitted = false;
    originalStart.apply(this, arguments);
    if (byId('testContainer').classList.contains('hidden')) {
      isSubmitted = true; // the name or e-mail is still missing
      return;
    }
    pending = null;
    delivered = false;
    running = true;
    write('writing');
  };

  var originalPractice = showPracticeResults;
  showPracticeResults = function () {
    running = false;
    originalPractice.apply(this, arguments);
    write('done');
  };

  // ---- sending ----

  function fieldsOf(body) {
    var out = {};
    if (typeof FormData !== 'undefined' && body instanceof FormData) {
      body.forEach(function (value, name) {
        out[name] = value;
      });
    } else {
      Object.keys(body || {}).forEach(function (name) {
        out[name] = body[name];
      });
    }
    return out;
  }

  function loadSender() {
    if (realSend) return realSend;
    return new Promise(function (ok, fail) {
      var wrapper = window.ihMail;
      var script = document.createElement('script');
      script.src = '/portal/ih-mail.js?' + Date.now();
      script.onload = function () {
        realSend = window.ihMail;
        window.ihMail = wrapper;
        ok(realSend);
      };
      script.onerror = function () {
        script.remove();
        fail(new Error('No internet connection.'));
      };
      document.head.appendChild(script);
    });
  }

  function sendOnce() {
    return new Promise(function (ok, fail) {
      var timer = setTimeout(function () {
        fail(new Error('The server did not answer in time.'));
      }, SEND_TIMEOUT);
      Promise.resolve()
        .then(loadSender)
        .then(function (send) {
          return send({ method: 'POST', body: pending });
        })
        .then(function (res) {
          return res.json();
        })
        .then(function (out) {
          clearTimeout(timer);
          if (out.success) ok();
          else fail(new Error(out.message || 'The server did not accept it.'));
        })
        .catch(function (error) {
          clearTimeout(timer);
          fail(error);
        });
    });
  }

  /** Resolves only once the server has the message; until then the student can try again. */
  function deliver() {
    return new Promise(function (resolve) {
      function attempt() {
        showSending();
        sendOnce().then(
          function () {
            delivered = true;
            inFlight = null;
            write('sent');
            closePanel();
            resolve({
              ok: true,
              status: 200,
              json: function () {
                return Promise.resolve({ success: true });
              },
            });
          },
          function (error) {
            showFailed(error && error.message, attempt);
          },
        );
      }
      attempt();
    });
  }

  window.ihMail = function (options) {
    if (inFlight) return inFlight;
    pending = fieldsOf(options.body);
    delivered = false;
    running = false;
    isSubmitted = true;
    clearInterval(timerInterval);
    byId('answerTextarea').disabled = true;
    write('sending');
    inFlight = deliver();
    return inFlight;
  };

  window.addEventListener('beforeunload', function (e) {
    if (pending && !delivered) {
      e.preventDefault();
      e.returnValue = '';
    }
  });

  // ---- the panel over the page ----

  function make(tag, text, style) {
    var el = document.createElement(tag);
    if (text) el.textContent = text;
    if (style) el.style.cssText = style;
    return el;
  }

  function closePanel() {
    var old = byId('essaySafety');
    if (old) old.remove();
  }

  function panel(title, lines) {
    closePanel();
    var modal = make('div', '', 'z-index:1100');
    modal.id = 'essaySafety';
    modal.className = 'modal';
    var box = make('div', '', 'max-width:560px;max-height:92vh;overflow:auto');
    box.className = 'modal-content';
    box.appendChild(make('h2', title));
    lines.forEach(function (line) {
      box.appendChild(make('p', line));
    });
    modal.appendChild(box);
    document.body.appendChild(modal);
    return box;
  }

  function buttons(box, list) {
    var row = make('div', '', 'flex-wrap:wrap');
    row.className = 'modal-buttons';
    list.forEach(function (item) {
      var button = make('button', item.label, 'max-width:none');
      button.type = 'button';
      if (item.main) button.className = 'submit-btn';
      button.onclick = function () {
        item.run(button);
      };
      row.appendChild(button);
    });
    box.appendChild(row);
  }

  function essayText(name, email, texts) {
    var keys = Object.keys(texts);
    var parts = [CONFIG.testNumber, name + ' <' + email + '>'];
    keys.forEach(function (key) {
      var title = keys.length > 1 ? 'TASK ' + key.replace('task', '') : 'ESSAY';
      parts.push('\n=== ' + title + ' ===\n' + texts[key]);
    });
    return parts.join('\n');
  }

  function essayBox(box, text) {
    var area = make(
      'textarea',
      '',
      'width:100%;height:180px;padding:10px;border:1px solid var(--line);border-radius:12px;' +
        'font:14px/1.5 inherit;color:var(--ink);background:var(--card);text-align:left',
    );
    area.readOnly = true;
    area.value = text;
    box.appendChild(area);
    return {
      label: 'Copy my writing',
      run: function (button) {
        function done() {
          button.textContent = 'Copied';
        }
        function byHand() {
          area.select();
          if (document.execCommand('copy')) done();
        }
        if (navigator.clipboard) navigator.clipboard.writeText(text).then(done, byHand);
        else byHand();
      },
    };
  }

  function showSending() {
    panel('Sending your writing…', ['Please wait. Do not close or reload this page.']);
  }

  function showFailed(reason, retry) {
    var box = panel('Your writing was NOT sent', [
      'Do not close this page. Check your internet connection and press Send again.',
      'If it still fails, press Copy my writing and send the text to your teacher.',
      'Reason: ' + (reason || 'unknown'),
    ]);
    var copy = essayBox(box, essayText(studentName, studentEmail, answers));
    buttons(box, [copy, { label: 'Send again', main: true, run: retry }]);
  }

  // ---- writing left from last time ----

  function showDone() {
    byId('submissionDetails').textContent = 'Your writing was sent to ' + CONFIG.teacherEmail;
    byId('successModal').classList.remove('hidden');
  }

  function restore(draft) {
    studentName = draft.name;
    studentEmail = draft.email;
    isPracticeMode = !!draft.practice;
    Object.keys(answers).forEach(function (key) {
      answers[key] = (draft.answers && draft.answers[key]) || '';
    });
    violationCount = draft.violationCount || 0;
    violationLog = draft.violationLog || [];
    startTime = draft.startTime;
  }

  function secondsLeft(draft) {
    var used = (Date.now() - draft.startTime) / 1000;
    return Math.max(0, Math.floor(CONFIG.totalTimeMinutes * 60 - used));
  }

  function carryOn(draft) {
    var keys = Object.keys(answers);
    closePanel();
    byId('studentModal').classList.add('hidden');
    byId('testContainer').classList.remove('hidden');
    byId('answerTextarea').disabled = false;
    isSubmitted = false;
    if (!isPracticeMode) {
      violationLog.push({
        type: 'Page reopened and saved writing continued',
        time: new Date().toLocaleTimeString(),
      });
      requestFullscreen();
    }
    loadTask(keys.indexOf(draft.current) >= 0 ? draft.current : keys[0]);
    showTestModeWarning();
    byId('answerTextarea').addEventListener('input', updateWordCount);
    running = true;
    if (isPracticeMode) {
      byId('timer').textContent = 'Practice Mode - No Timer';
    } else {
      totalSeconds = secondsLeft(draft);
      updateTimerDisplay();
      startTimer();
    }
    write('writing');
  }

  function offer(draft) {
    var unsent = draft.phase === 'sending';
    var left = !unsent && !draft.practice ? secondsLeft(draft) : null;
    var box = panel(unsent ? 'Your writing may not have been sent' : 'You have unfinished writing', [
      'Saved on this computer for ' + draft.name + ', ' + new Date(draft.savedAt).toLocaleString(),
    ]);
    var copy = essayBox(box, essayText(draft.name, draft.email, draft.answers));
    var main;
    if (unsent || left === 0) {
      main = {
        label: 'Send it now',
        main: true,
        run: function () {
          restore(draft);
          closePanel();
          if (unsent && draft.pending) {
            pending = draft.pending;
            isSubmitted = true;
            inFlight = deliver();
            inFlight.then(showDone);
          } else {
            totalSeconds = 0;
            sendEmailSubmission();
          }
        },
      };
    } else {
      main = {
        label: draft.practice
          ? 'Continue practising'
          : 'Continue (' + Math.ceil(left / 60) + ' min left)',
        main: true,
        run: function () {
          restore(draft);
          carryOn(draft);
        },
      };
    }
    var fresh = {
      label: 'Start a new test',
      run: function () {
        if (!confirm('Start a new test? Copy the writing above first if you still need it.')) return;
        try {
          localStorage.setItem(KEY + ':previous', JSON.stringify(draft));
          localStorage.removeItem(KEY);
        } catch (e) {
          // Nothing to do: the start screen is shown either way.
        }
        closePanel();
      },
    };
    buttons(box, [fresh, copy, main]);
  }

  var saved = read();
  if (
    saved &&
    (saved.phase === 'writing' || saved.phase === 'sending') &&
    Object.keys(saved.answers || {}).some(function (key) {
      return String(saved.answers[key]).trim() !== '';
    })
  ) {
    offer(saved);
  }
})();
