"""
BatchWise Insights - live Python dashboard (Dash + Plotly + pandas).

Reads the real data from the BatchWise Spring Boot REST API and redraws every
chart every few seconds, so any change made in the BatchWise app (new student,
enrolment, attendance update, ...) shows up here automatically.

Run:   .venv/bin/python app.py        then open http://127.0.0.1:8050
Env:   API_URL   (default http://localhost:8080/api)
       REFRESH_SECONDS (default 5)
"""
from __future__ import annotations

import json
import os
from datetime import datetime

import pandas as pd
import plotly.express as px
import plotly.graph_objects as go
import requests
from dash import Dash, Input, Output, dcc, html

ON_VERCEL = bool(os.environ.get("VERCEL"))
# Live mode reads the API. On Vercel (no backend deployed) the default is the bundled snapshot,
# unless API_URL is set to a reachable API.
API_URL = os.environ.get("API_URL", "" if ON_VERCEL else "http://localhost:8080/api").rstrip("/")
SNAPSHOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "data", "snapshot.json")
LIVE = bool(API_URL)
URL_PREFIX = os.environ.get("URL_PREFIX", "/python/" if ON_VERCEL else "/")
REFRESH_SECONDS = int(os.environ.get("REFRESH_SECONDS", "5"))

# Colour-blind-safe categorical palette, always used in this order
BLUE, ORANGE, AQUA, YELLOW = "#257de0", "#f47230", "#00b894", "#f2a600"
STATUS_COLORS = {"ENROLLED": BLUE, "WAITLISTED": ORANGE, "COMPLETED": AQUA, "WITHDRAWN": YELLOW}
MODE_COLORS = {"CLASSROOM": BLUE, "ONLINE": ORANGE, "HYBRID": AQUA}
SEQ_BLUES = ["#f3f5f8", "#cce3fd", "#84b9f3", "#338ced", "#1b64be", "#0e3d7e"]
TEXT, MUTED, GRID = "#191919", "#666666", "#e6e9ef"


# ---------------------------------------------------------------- data
_snapshot: dict | None = None


def fetch(path: str) -> list[dict]:
    global _snapshot
    if not LIVE:
        if _snapshot is None:
            with open(SNAPSHOT, encoding="utf-8") as f:
                _snapshot = json.load(f)
        return _snapshot[path]
    r = requests.get(f"{API_URL}/{path}", timeout=5)
    r.raise_for_status()
    return r.json()


def load() -> dict[str, pd.DataFrame]:
    courses = pd.DataFrame(fetch("courses"))
    batches = pd.json_normalize(fetch("batches"))  # flattens seats.* columns
    enrol = pd.DataFrame(fetch("enrolments"))
    students = pd.DataFrame(fetch("students"))

    courses["fee"] = courses["fee"].astype(float)
    for c in ("startDate", "endDate"):
        batches[c] = pd.to_datetime(batches[c])
    enrol["enrolmentDate"] = pd.to_datetime(enrol["enrolmentDate"])
    enrol["attendancePercentage"] = enrol["attendancePercentage"].fillna(0).astype(float)
    students["registrationDate"] = pd.to_datetime(students["registrationDate"])

    # Join: enrolment -> batch -> course
    enrol = enrol.merge(batches[["batchId", "courseId", "trainerName", "mode"]], on="batchId", how="left")
    enrol = enrol.merge(courses[["courseId", "courseCode", "fee"]], on="courseId", how="left")
    enrol["paying"] = enrol["status"].isin(["ENROLLED", "COMPLETED"])
    return {"courses": courses, "batches": batches, "enrol": enrol, "students": students}


# ---------------------------------------------------------------- styling
def style(fig: go.Figure, title: str, height: int = 340, legend: bool = True) -> go.Figure:
    fig.update_layout(
        title={"text": title, "x": 0.01, "y": 0.97, "yanchor": "top", "yref": "container",
               "font": {"size": 15, "color": TEXT}},
        height=height, margin={"l": 10, "r": 20, "t": 85 if legend else 50, "b": 10},
        paper_bgcolor="white", plot_bgcolor="white",
        font={"family": "Inter, Helvetica, Arial, sans-serif", "size": 12, "color": TEXT},
        showlegend=legend,
        legend={"orientation": "h", "y": 1.0, "yanchor": "bottom", "x": 0, "title": None},
        hoverlabel={"bgcolor": TEXT, "font_color": "white"},
    )
    fig.update_xaxes(gridcolor=GRID, zeroline=False, title=None)
    fig.update_yaxes(gridcolor=GRID, zeroline=False, title=None)
    return fig


def inr(x: float) -> str:
    """Indian digit grouping: 266000 -> 2,66,000"""
    s = str(int(round(x)))
    if len(s) <= 3:
        return "₹" + s
    head, tail = s[:-3], s[-3:]
    parts = []
    while len(head) > 2:
        parts.insert(0, head[-2:])
        head = head[:-2]
    if head:
        parts.insert(0, head)
    return "₹" + ",".join(parts + [tail])


# ---------------------------------------------------------------- charts
def kpis(d) -> list[tuple[str, str, str]]:
    b, e = d["batches"], d["enrol"]
    live = b[b["status"] != "CANCELLED"]
    cap, occ = live["capacity"].sum(), live["seats.occupied"].sum()
    rec = e[e["paying"] & (e["attendancePercentage"] > 0)]
    revenue = (e[e["paying"]]["fee"]).sum()
    return [
        ("Fee revenue", inr(revenue), f"{int(e['paying'].sum())} paying seats"),
        ("Seat occupancy", f"{(occ / cap * 100 if cap else 0):.0f}%", f"{occ} of {cap} seats, excl. cancelled"),
        ("Avg attendance", f"{rec['attendancePercentage'].mean() if len(rec) else 0:.1f}%", f"across {len(rec)} recorded seats"),
        ("Total enrolments", str(len(e)), f"{len(d['students'])} students · {len(b)} batches"),
    ]


def fig_enrol_by_course(d):
    e, c = d["enrol"], d["courses"]
    t = e.groupby(["courseCode", "status"]).size().reset_index(name="n")
    order = e.groupby("courseCode").size().reindex(c["courseCode"], fill_value=0).sort_values().index.tolist()
    fig = px.bar(t, x="n", y="courseCode", color="status", orientation="h",
                 color_discrete_map=STATUS_COLORS, category_orders={"courseCode": order, "status": list(STATUS_COLORS)},
                 labels={"n": "Enrolments", "courseCode": "Course", "status": "Status"})
    fig.update_traces(marker_line_color="white", marker_line_width=2)
    fig.for_each_trace(lambda t: t.update(name=t.name.title()))
    fig.update_yaxes(categoryorder="array", categoryarray=order)
    return style(fig, "Enrolments by course (stacked bar)")


def fig_revenue(d):
    e, c = d["enrol"], d["courses"]
    rev = e[e["paying"]].groupby("courseCode")["fee"].sum().reindex(c["courseCode"], fill_value=0).sort_values()
    fig = go.Figure(go.Bar(x=rev.values, y=rev.index, orientation="h", marker_color=BLUE,
                           text=[inr(v) for v in rev.values], textposition="outside", cliponaxis=False,
                           hovertemplate="%{y}: ₹%{x:,.0f}<extra></extra>"))
    fig.update_xaxes(range=[0, max(rev.max(), 1) * 1.2])
    return style(fig, "Fee revenue by course (bar)", legend=False)


def fig_occupancy(d):
    b = d["batches"]
    b = b[b["status"] != "CANCELLED"].assign(pct=lambda x: x["seats.occupied"] / x["capacity"] * 100).sort_values("pct")
    fig = go.Figure([
        go.Bar(x=b["capacity"], y=b["batchCode"], orientation="h", marker_color="#eef1f5", name="Capacity",
               hovertemplate="%{y}: capacity %{x}<extra></extra>"),
        go.Bar(x=b["seats.occupied"], y=b["batchCode"], orientation="h", marker_color=BLUE, name="Occupied",
               text=[f"{o}/{c}" for o, c in zip(b["seats.occupied"], b["capacity"])], textposition="outside",
               hovertemplate="%{y}: %{x} seats filled<extra></extra>"),
    ])
    fig.update_layout(barmode="overlay")
    return style(fig, "Seat occupancy by batch (bar on capacity track)")


def fig_attendance(d):
    e = d["enrol"]
    a = (e[e["paying"] & (e["attendancePercentage"] > 0)]
         .groupby("batchCode")["attendancePercentage"].mean().sort_values())
    fig = go.Figure(go.Bar(x=a.values, y=a.index, orientation="h", marker_color=BLUE,
                           text=[f"{v:.1f}%" for v in a.values], textposition="outside", cliponaxis=False,
                           hovertemplate="%{y}: %{x:.1f}%<extra></extra>"))
    fig.add_vline(x=75, line_dash="dash", line_color=TEXT, annotation_text="75% target", annotation_position="top")
    fig.update_xaxes(range=[0, 105], ticksuffix="%")
    return style(fig, "Average attendance by batch (bar + reference line)", legend=False)


def fig_registrations(d):
    s = d["students"]
    m = s.set_index("registrationDate").resample("MS").size()
    fig = go.Figure(go.Bar(x=m.index.strftime("%b %y"), y=m.values, marker_color=BLUE,
                           hovertemplate="%{x}: %{y} registrations<extra></extra>"))
    fig.update_yaxes(dtick=1)
    return style(fig, "Student registrations per month (column)", legend=False)


def fig_gantt(d):
    b = d["batches"].sort_values("startDate")
    b = b.assign(finish=b["endDate"] + pd.Timedelta(days=1))
    fig = px.timeline(b, x_start="startDate", x_end="finish", y="batchCode", color="mode",
                      color_discrete_map=MODE_COLORS, hover_data={"courseTitle": True, "status": True, "mode": False},
                      category_orders={"mode": list(MODE_COLORS), "batchCode": b["batchCode"].tolist()})
    fig.for_each_trace(lambda t: t.update(name=t.name.title()))
    fig.add_vline(x=datetime.now().timestamp() * 1000, line_color=TEXT, line_width=2)
    cancelled = b[b["status"] == "CANCELLED"]["batchCode"].tolist()
    for tr in fig.data:  # hatch cancelled batches
        tr.marker.pattern = {"shape": ["/" if y in cancelled else "" for y in tr.y]}
    return style(fig, "Batch schedule by delivery mode (Gantt)  ·  line = today", height=380)


def fig_donut(d):
    m = d["batches"]["mode"].value_counts().reindex(list(MODE_COLORS), fill_value=0)
    fig = go.Figure(go.Pie(labels=[x.title() for x in m.index], values=m.values, hole=0.6, sort=False,
                           marker={"colors": list(MODE_COLORS.values()), "line": {"color": "white", "width": 2}},
                           textinfo="label+percent", hovertemplate="%{label}: %{value} batches<extra></extra>"))
    fig.add_annotation(text=f"<b>{m.sum()}</b><br>batches", showarrow=False, font={"size": 16})
    return style(fig, "Batches by delivery mode (donut)", legend=False, height=380)


def fig_cumulative(d):
    e = d["enrol"].sort_values("enrolmentDate")
    daily = e.groupby(e["enrolmentDate"].dt.normalize()).size().cumsum()
    fig = go.Figure(go.Scatter(x=daily.index, y=daily.values, mode="lines", line={"color": BLUE, "width": 2},
                               fill="tozeroy", fillcolor="rgba(37,125,224,0.12)",
                               hovertemplate="%{x|%d %b %Y}: %{y} enrolments<extra></extra>"))
    fig.update_layout(hovermode="x unified")
    return style(fig, "Cumulative enrolments over time (line / area)", legend=False, height=380)


def fig_bubble(d):
    c, e = d["courses"], d["enrol"]
    seats = e[e["paying"]].groupby("courseCode").size()
    c = c.assign(seats=c["courseCode"].map(seats).fillna(0).astype(int),
                 state=c["active"].map({True: "Active course", False: "Inactive course"}))
    fig = px.scatter(c, x="durationHours", y="fee", size=c["seats"] + 1, color="state", text="courseCode",
                     color_discrete_map={"Active course": BLUE, "Inactive course": ORANGE}, size_max=40,
                     hover_data={"title": True, "seats": True, "durationHours": True, "fee": ":,.0f", "state": False})
    fig.update_traces(textposition="middle right", marker_line_color="white", marker_line_width=2)
    fig.update_xaxes(title="Duration (hours)", ticksuffix="h", range=[0, c["durationHours"].max() * 1.2])
    fig.update_yaxes(title="Fee (₹)", tickprefix="₹")
    return style(fig, "Course fee vs duration (bubble size = paying seats)", height=380)


def fig_histogram(d):
    e = d["enrol"]
    att = e[e["paying"] & (e["attendancePercentage"] > 0)]["attendancePercentage"]
    bins = pd.cut(att, [0, 60, 70, 80, 90, 100.0001], right=False,
                  labels=["< 60%", "60–70%", "70–80%", "80–90%", "90–100%"])
    h = bins.value_counts().sort_index()
    fig = go.Figure(go.Bar(x=h.index.astype(str), y=h.values, marker_color=BLUE,
                           hovertemplate="%{x}: %{y} seats<extra></extra>"))
    fig.update_layout(bargap=0.05)
    fig.update_yaxes(dtick=1)
    return style(fig, "Attendance distribution (histogram)", legend=False)


def fig_heatmap(d):
    b = d["batches"]
    b = b[b["status"] != "CANCELLED"]
    months = pd.date_range(b["startDate"].min().replace(day=1), b["endDate"].max(), freq="MS")
    trainers = sorted(b["trainerName"].unique())
    z, txt = [], []
    for t in trainers:
        mine = b[b["trainerName"] == t]
        row, trow = [], []
        for m in months:
            m_end = m + pd.offsets.MonthEnd(0)
            hit = mine[(mine["startDate"] <= m_end) & (mine["endDate"] >= m)]
            row.append(len(hit))
            trow.append(", ".join(hit["batchCode"]) or "—")
        z.append(row)
        txt.append(trow)
    zmax = max(2, max(max(r) for r in z))
    fig = go.Figure(go.Heatmap(
        z=z, x=months.strftime("%b %y"), y=trainers, text=[[v or "" for v in r] for r in z], texttemplate="%{text}", customdata=txt,
        colorscale=[[i / (len(SEQ_BLUES) - 1), c] for i, c in enumerate(SEQ_BLUES)], zmin=0, zmax=zmax,
        xgap=2, ygap=2, colorbar={"title": "Batches"},
        hovertemplate="%{y} · %{x}<br>%{z} batch(es): %{customdata}<extra></extra>"))
    fig.update_yaxes(autorange="reversed")
    return style(fig, "Trainer workload by month (heatmap)", legend=False, height=380)


CHARTS = [
    ("enrol", fig_enrol_by_course), ("rev", fig_revenue),
    ("occ", fig_occupancy), ("att", fig_attendance),
    ("reg", fig_registrations), ("hist", fig_histogram),
    ("gantt", fig_gantt), ("line", fig_cumulative),
    ("bubble", fig_bubble), ("donut", fig_donut),
    ("heat", fig_heatmap),
]

# ---------------------------------------------------------------- layout
app = Dash(__name__, title="BatchWise Insights · Python", url_base_pathname=URL_PREFIX)
server = app.server  # WSGI entry point (used by the Vercel Python function)
CARD = {"background": "white", "borderRadius": "8px", "border": "1px solid #e6e9ef",
        "boxShadow": "0 1px 2px rgba(16,24,40,.04)", "padding": "6px"}
GRID2 = {"display": "grid", "gridTemplateColumns": "repeat(auto-fit, minmax(520px, 1fr))", "gap": "16px", "marginBottom": "16px"}

app.layout = html.Div(style={"background": "#f5f7fb", "minHeight": "100vh", "fontFamily": "Inter, Helvetica, Arial, sans-serif"}, children=[
    html.Div(style={"background": "#1f3a5f", "color": "white", "padding": "14px 28px", "display": "flex",
                    "justifyContent": "space-between", "alignItems": "center"}, children=[
        html.Div([html.A("← BatchWise", href="/" if ON_VERCEL else "http://localhost:4200/insights",
                         style={"color": "white", "marginRight": "18px", "textDecoration": "none", "opacity": .85}),
                  html.B("BatchWise Insights"), html.Span("  ·  Python dashboard (Dash + Plotly)", style={"opacity": .75})]),
        html.Div(id="updated", style={"fontSize": "13px", "opacity": .85}),
    ]),
    html.Div(style={"maxWidth": "1400px", "margin": "0 auto", "padding": "20px 24px"}, children=[
        html.Div(id="error"),
        html.Div(id="kpis", style={"display": "grid", "gridTemplateColumns": "repeat(auto-fit, minmax(220px, 1fr))",
                                   "gap": "16px", "marginBottom": "16px"}),
        *[html.Div(style=GRID2, children=[html.Div(dcc.Graph(id=a, config={"displaylogo": False}), style=CARD)
                                          for a, _ in CHARTS[i:i + 2]]) for i in range(0, len(CHARTS), 2)],
    ]),
    dcc.Interval(id="tick", interval=REFRESH_SECONDS * 1000),
])


@app.callback(
    [Output("kpis", "children"), Output("updated", "children"), Output("error", "children")]
    + [Output(cid, "figure") for cid, _ in CHARTS],
    Input("tick", "n_intervals"),
)
def refresh(_):
    now = datetime.now().strftime("%H:%M:%S")
    try:
        d = load()
    except Exception as exc:  # API down: keep the page up and say why
        msg = html.Div(f"Cannot reach the BatchWise API at {API_URL} ({exc.__class__.__name__}). "
                       "Start MySQL and the Spring Boot app; retrying automatically…",
                       style={"background": "#fdecea", "color": "#8a1c1c", "padding": "10px 14px",
                              "borderRadius": "6px", "marginBottom": "16px"})
        empty = style(go.Figure(), "Waiting for data…", legend=False)
        return [], f"Last attempt {now}", msg, *[empty for _ in CHARTS]

    tiles = [html.Div(style={**CARD, "padding": "16px 18px"}, children=[
        html.Div(label, style={"color": MUTED, "fontSize": "13px"}),
        html.Div(value, style={"fontSize": "28px", "fontWeight": 600, "margin": "2px 0"}),
        html.Div(sub, style={"color": MUTED, "fontSize": "12px"}),
    ]) for label, value, sub in kpis(d)]
    status = (f"Live · updates every {REFRESH_SECONDS}s · last update {now}" if LIVE
              else f"Data snapshot (no live API online) · checked {now}")
    return tiles, status, None, *[f(d) for _, f in CHARTS]


if __name__ == "__main__":
    app.run(host="127.0.0.1", port=int(os.environ.get("PORT", "8050")), debug=False)
