JARVIS - quick start (Mac and Windows)

1. Get a Gemini key at https://aistudio.google.com/apikey
2. Put it in the settings file after GEMINI_API_KEY= and save:
   - Windows: rename "jarvis.env.example" (next to Jarvis.exe) to "jarvis.env" and open it in Notepad.
     (Installed version: the file is %APPDATA%\Jarvis\jarvis.env, created on first start.)
   - Mac: start Jarvis once, then click the menu-bar icon > "Open settings".
   Restart Jarvis after saving (menu > Restart Jarvis).
3. Start it:
   - Windows: double-click Jarvis.exe. If "Windows protected your PC" appears,
     click "More info" then "Run anyway" (the app is not signed yet).
   - Mac: move Jarvis.app to Applications. The first time, right-click it > Open > Open
     (the app is not signed yet). Allow Microphone, Screen Recording and Accessibility
     when asked (System Settings > Privacy & Security). Restart Jarvis after allowing them.
4. A bar with a glowing orb appears at the bottom of the screen, and an icon in the
   system tray (Windows) or menu bar (Mac).
5. Say "Hey Jarvis", or press Ctrl+Alt+J (Mac: Cmd+Option+J). Then just talk.
   You can also type in the bar.

Stop everything at once: Ctrl+Alt+K (Mac: Cmd+Option+K), or the red Stop button.
Jarvis asks before it sends, deletes, buys, posts or submits anything:
say yes/no, or press Allow Ctrl+Alt+Y / Decline Ctrl+Alt+N (Mac: Cmd+Option+Y / N).
Moving your mouse while Jarvis works pauses it. Say "continue" to go on.

Bigger jobs: just ask ("find the price of X on these sites"). The agent team works in the
background and shows its steps above the bar, says what it's doing, and asks questions
out loud. It drives its own "Jarvis Browser" window: sign in to sites there once yourself.

Teach it about you: say "remember that ...", or menu > "Open my notes" and write facts
in about-me.md.

No key yet? Jarvis still starts with a stand-in model. Type test phrases in the bar:
"open notepad", "type hello", "press enter", "click 500 300", "what time is it".

Log file: menu > "Open log"
  Windows: %APPDATA%\Jarvis\jarvis.log
  Mac:     ~/Library/Application Support/Jarvis/jarvis.log
