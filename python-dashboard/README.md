# BatchWise Insights: live Python dashboard

A Python version of the Insights page built with **Dash, Plotly and pandas**.
It reads the real data from the BatchWise Spring Boot API and **redraws every chart every 5 seconds**,
so any change made in the BatchWise app (new student, enrolment, attendance, batch) appears automatically.

Charts: KPI tiles, stacked bar, bar, bar on capacity track, bar with target line, column,
histogram, Gantt timeline, line/area, bubble, donut and heatmap.

## Run

1. Start MySQL and the API: `cd ../training-institute-api && mvn spring-boot:run`
2. Install once:
   ```bash
   python3 -m venv .venv
   .venv/bin/pip install -r requirements.txt
   ```
3. Start the dashboard: `.venv/bin/python app.py`
4. Open http://127.0.0.1:8050

Options (environment variables): `API_URL` (default `http://localhost:8080/api`),
`REFRESH_SECONDS` (default `5`), `PORT` (default `8050`).
