"""Vercel Python function: serves the Dash dashboard (python-dashboard/app.py) at /python/."""
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "python-dashboard"))

from app import server as app  # noqa: E402  (WSGI app picked up by the Vercel runtime)
