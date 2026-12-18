# Team Trivia (fill-in-the-blank scoring tool)

You read the questions and show them on your slides. Teams scan a QR code, type a team name, and type their
answers into blank fields on their phones. You grade on the host page and publish scores.

## Run it
    npm install
    HOST_KEY=pick-a-password npm start        # http://localhost:3000

Players: `/`      Host (use a laptop): `/host` (enter your HOST_KEY)

## Running a round
1. Host: choose number of questions + points each, click **Start round**. Phones show numbered answer boxes.
2. Teams type (answers save as they type) and tap Submit. Edits are allowed until you close the round.
3. Host: **Close round**. Grade one question at a time. Identical answers (ignoring caps, punctuation and a leading
   the/a/an) are grouped: one click ✓ / ½ / ✗ grades every team that wrote it. Click the same button again to undo.
4. Host: **Publish scores**. Teams see their answers with marks, round points, total and rank.

## Put it online (free options: Render, Railway, Fly.io)
1. Put this folder in a GitHub repo.
2. Render: New > Web Service > connect repo. Build `npm install`, Start `npm start`.
3. Add environment variable `HOST_KEY` with your own password.
4. Open `https://your-app.onrender.com/host`; the QR code there points players to the site.

Notes: game state is kept in memory (a restart clears it). Free tiers sleep when idle, so open the site before the event.
