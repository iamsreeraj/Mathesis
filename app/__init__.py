import os
import re
from datetime import date, datetime, timedelta, timezone
from functools import wraps
from uuid import UUID

import requests
from flask import Flask, g, jsonify, render_template, request

try:
    from dotenv import load_dotenv
except ImportError:  # Environment variables can also be supplied directly by the shell/host.
    def load_dotenv():
        return False


def create_app(test_config=None):
    load_dotenv()
    app = Flask(__name__)
    app.config.update(
        SECRET_KEY=os.getenv("FLASK_SECRET_KEY", "dev-only-change-me").strip(),
        SUPABASE_URL=os.getenv("SUPABASE_URL", "").strip().rstrip("/"),
        SUPABASE_ANON_KEY=os.getenv("SUPABASE_ANON_KEY", "").strip(),
    )
    if test_config:
        app.config.update(test_config)

    def require_auth(view):
        @wraps(view)
        def wrapped(*args, **kwargs):
            authorization = request.headers.get("Authorization", "")
            scheme, _, token = authorization.partition(" ")
            if scheme.lower() != "bearer" or not token:
                return jsonify(error="Authentication required."), 401
            if not app.config["SUPABASE_URL"] or not app.config["SUPABASE_ANON_KEY"]:
                app.logger.error("Supabase configuration is missing")
                return jsonify(error="The service is not configured yet."), 503
            try:
                response = requests.get(
                    f"{app.config['SUPABASE_URL']}/auth/v1/user",
                    headers={
                        "apikey": app.config["SUPABASE_ANON_KEY"],
                        "Authorization": f"Bearer {token}",
                    },
                    timeout=8,
                )
            except requests.RequestException:
                app.logger.exception("Supabase Auth could not be reached")
                return jsonify(error="Sign-in verification is temporarily unavailable."), 503
            if response.status_code != 200:
                return jsonify(error="Your session is invalid or has expired."), 401
            try:
                user = response.json()
                user_id = user.get("id")
                if not user_id:
                    raise ValueError("missing user id")
            except (ValueError, requests.exceptions.JSONDecodeError):
                return jsonify(error="Sign-in verification failed."), 401
            g.user = user
            g.access_token = token
            return view(*args, **kwargs)

        return wrapped

    def supabase_rows(table, query):
        response = requests.get(
            f"{app.config['SUPABASE_URL']}/rest/v1/{table}",
            params=query,
            headers={
                "apikey": app.config["SUPABASE_ANON_KEY"],
                "Authorization": f"Bearer {g.access_token}",
            },
            timeout=8,
        )
        response.raise_for_status()
        return response.json()

    def supabase_write(method, table, query=None, payload=None):
        response = requests.request(
            method,
            f"{app.config['SUPABASE_URL']}/rest/v1/{table}",
            params=query,
            json=payload,
            headers={
                "apikey": app.config["SUPABASE_ANON_KEY"],
                "Authorization": f"Bearer {g.access_token}",
                "Content-Type": "application/json",
                "Prefer": "return=representation",
            },
            timeout=8,
        )
        response.raise_for_status()
        return response.json() if response.content else []

    def validate_path_payload(data, creating=False):
        if not isinstance(data, dict):
            return None, "Send learning path details as a JSON object."
        allowed = {"name", "description", "category", "status"}
        if set(data) - allowed:
            return None, "The request contains an unsupported field."
        if creating and "name" not in data:
            return None, "A learning path name is required."
        clean = {}
        for field, limit in (("name", 120), ("description", 2000), ("category", 60)):
            if field not in data:
                continue
            value = data[field]
            if not isinstance(value, str):
                return None, f"{field.capitalize()} must be text."
            value = value.strip()
            if field == "name" and not value:
                return None, "A learning path name is required."
            if len(value) > limit:
                return None, f"{field.capitalize()} must be {limit} characters or fewer."
            clean[field] = value
        if "status" in data:
            status = data["status"]
            if not isinstance(status, str) or status not in {"active", "paused", "completed", "archived"}:
                return None, "Choose a valid learning path status."
            clean["status"] = status
        if creating:
            clean.setdefault("description", "")
            clean.setdefault("category", "General")
            clean.setdefault("status", "active")
        if not clean:
            return None, "Change at least one learning path field."
        return clean, None

    def validate_named_payload(data, creating=False, max_name=120):
        if not isinstance(data, dict) or set(data) - {"name", "description"}:
            return None, "Send a name and optional description."
        clean = {}
        for field, limit in (("name", max_name), ("description", 2000)):
            if field not in data:
                continue
            value = data[field]
            if not isinstance(value, str):
                return None, f"{field.capitalize()} must be text."
            value = value.strip()
            if field == "name" and not value:
                return None, "A name is required."
            if len(value) > limit:
                return None, f"{field.capitalize()} must be {limit} characters or fewer."
            clean[field] = value
        if creating and "name" not in clean:
            return None, "A name is required."
        if not clean:
            return None, "Change at least one field."
        return clean, None

    def validate_topic_payload(data, creating=False):
        if not isinstance(data, dict) or set(data) - {"name", "status"}:
            return None, "Send a topic name and optional status."
        clean = {}
        if "name" in data:
            name = data["name"]
            if not isinstance(name, str):
                return None, "Topic name must be text."
            name = name.strip()
            if not name:
                return None, "A topic name is required."
            if len(name) > 180:
                return None, "Topic name must be 180 characters or fewer."
            clean["name"] = name
        if "status" in data:
            status = data["status"]
            if not isinstance(status, str) or status not in {"pending", "ongoing", "completed"}:
                return None, "Choose pending, ongoing, or completed."
            clean["status"] = status
        if creating:
            if "name" not in clean:
                return None, "A topic name is required."
            clean.setdefault("status", "pending")
        if not clean:
            return None, "Change at least one topic field."
        return clean, None

    def validate_journal_payload(data, creating=False):
        fields = {"title", "entry_date", "what_learned", "notes", "learning_path_id", "subject_id"}
        if not isinstance(data, dict) or set(data) - fields:
            return None, "Journal entry contains invalid fields."
        clean = {}
        for field, limit in (("title", 160), ("what_learned", 10000), ("notes", 10000)):
            if field not in data:
                continue
            value = data[field]
            if not isinstance(value, str):
                return None, f"{field.replace('_', ' ').capitalize()} must be text."
            value = value.strip()
            if field == "title" and not value:
                return None, "A journal title is required."
            if len(value) > limit:
                return None, f"{field.replace('_', ' ').capitalize()} must be {limit} characters or fewer."
            clean[field] = value
        if "entry_date" in data:
            try:
                clean["entry_date"] = date.fromisoformat(data["entry_date"]).isoformat()
            except (TypeError, ValueError):
                return None, "Choose a valid journal date."
        for field in ("learning_path_id", "subject_id"):
            if field not in data:
                continue
            value = data[field]
            if value in (None, ""):
                clean[field] = None
                continue
            try:
                clean[field] = str(UUID(value))
            except (TypeError, ValueError, AttributeError):
                return None, f"Choose a valid {field.replace('_id', '').replace('_', ' ')}."
        if creating:
            if not clean.get("title"):
                return None, "A journal title is required."
            clean.setdefault("entry_date", datetime.now(timezone.utc).date().isoformat())
            clean.setdefault("what_learned", "")
            clean.setdefault("notes", "")
        if not clean:
            return None, "Change at least one journal field."
        return clean, None

    @app.get("/")
    def index():
        return render_template(
            "index.html",
            supabase_url=app.config["SUPABASE_URL"],
            supabase_anon_key=app.config["SUPABASE_ANON_KEY"],
        )

    @app.get("/health")
    def health():
        return jsonify(status="ok")

    @app.get("/api/dashboard")
    @require_auth
    def dashboard_data():
        week_start = (datetime.now(timezone.utc) - timedelta(days=7)).isoformat()
        try:
            profiles = supabase_rows("profiles", {"select": "full_name,timezone", "id": f"eq.{g.user['id']}", "limit": "1"})
            paths = supabase_rows("learning_paths", {"select": "id,name,status,category,created_at", "order": "created_at.desc"})
            topics = supabase_rows("topics", {"select": "id,status"})
            sessions = supabase_rows("study_sessions", {"select": "id,duration_minutes,started_at", "started_at": f"gte.{week_start}", "order": "started_at.desc"})
        except requests.RequestException:
            app.logger.exception("Supabase data request failed")
            return jsonify(error="Learning data is temporarily unavailable."), 503
        except ValueError:
            app.logger.exception("Supabase returned an invalid response")
            return jsonify(error="Learning data could not be read."), 503

        completed = sum(topic.get("status") == "completed" for topic in topics)
        overall = round(completed / len(topics) * 100) if topics else 0
        weekly_minutes = sum(session.get("duration_minutes", 0) or 0 for session in sessions)
        profile = profiles[0] if profiles else {}
        return jsonify(
            display_name=profile.get("full_name") or (g.user.get("user_metadata") or {}).get("full_name")
            or g.user.get("email", "Learner").split("@")[0],
            email=g.user.get("email", ""),
            timezone=profile.get("timezone", "Asia/Kolkata"),
            paths=paths,
            path_count=len(paths),
            completed_topics=completed,
            total_topics=len(topics),
            overall_progress=overall,
            weekly_minutes=weekly_minutes,
            recent_sessions=sessions,
        )

    @app.get("/api/learning-paths")
    @require_auth
    def list_learning_paths():
        try:
            paths = supabase_rows(
                "learning_paths",
                {"select": "id,name,description,category,status,created_at,updated_at", "order": "created_at.desc"},
            )
            return jsonify(paths=paths)
        except (requests.RequestException, ValueError):
            app.logger.exception("Could not list learning paths")
            return jsonify(error="Learning paths are temporarily unavailable."), 503

    @app.post("/api/learning-paths")
    @require_auth
    def create_learning_path():
        payload, error = validate_path_payload(request.get_json(silent=True), creating=True)
        if error:
            return jsonify(error=error), 400
        payload["user_id"] = g.user["id"]
        try:
            rows = supabase_write("POST", "learning_paths", payload=payload)
            return jsonify(path=rows[0]), 201
        except (requests.RequestException, ValueError, IndexError):
            app.logger.exception("Could not create learning path")
            return jsonify(error="The learning path could not be saved."), 503

    @app.patch("/api/learning-paths/<uuid:path_id>")
    @require_auth
    def update_learning_path(path_id):
        payload, error = validate_path_payload(request.get_json(silent=True))
        if error:
            return jsonify(error=error), 400
        payload["updated_at"] = datetime.now(timezone.utc).isoformat()
        try:
            rows = supabase_write(
                "PATCH", "learning_paths", query={"id": f"eq.{path_id}"}, payload=payload
            )
            if not rows:
                return jsonify(error="Learning path not found."), 404
            return jsonify(path=rows[0])
        except (requests.RequestException, ValueError, IndexError):
            app.logger.exception("Could not update learning path")
            return jsonify(error="The learning path could not be updated."), 503

    @app.delete("/api/learning-paths/<uuid:path_id>")
    @require_auth
    def delete_learning_path(path_id):
        try:
            rows = supabase_write("DELETE", "learning_paths", query={"id": f"eq.{path_id}"})
            if not rows:
                return jsonify(error="Learning path not found."), 404
            return jsonify(deleted=True)
        except (requests.RequestException, ValueError):
            app.logger.exception("Could not delete learning path")
            return jsonify(error="The learning path could not be deleted."), 503

    @app.get("/api/learning-paths/<uuid:path_id>/subjects")
    @require_auth
    def list_subjects(path_id):
        try:
            subjects = supabase_rows(
                "subjects",
                {"select": "id,learning_path_id,name,description,position,created_at,updated_at", "learning_path_id": f"eq.{path_id}", "order": "position.asc,created_at.asc"},
            )
            return jsonify(subjects=subjects)
        except (requests.RequestException, ValueError):
            app.logger.exception("Could not list subjects")
            return jsonify(error="Subjects are temporarily unavailable."), 503

    @app.post("/api/learning-paths/<uuid:path_id>/subjects")
    @require_auth
    def create_subject(path_id):
        payload, error = validate_named_payload(request.get_json(silent=True), creating=True)
        if error:
            return jsonify(error=error), 400
        payload.update(user_id=g.user["id"], learning_path_id=str(path_id))
        try:
            rows = supabase_write("POST", "subjects", payload=payload)
            return jsonify(subject=rows[0]), 201
        except (requests.RequestException, ValueError, IndexError):
            app.logger.exception("Could not create subject")
            return jsonify(error="The subject could not be saved."), 503

    @app.patch("/api/subjects/<uuid:subject_id>")
    @require_auth
    def update_subject(subject_id):
        payload, error = validate_named_payload(request.get_json(silent=True))
        if error:
            return jsonify(error=error), 400
        payload["updated_at"] = datetime.now(timezone.utc).isoformat()
        try:
            rows = supabase_write("PATCH", "subjects", query={"id": f"eq.{subject_id}"}, payload=payload)
            if not rows:
                return jsonify(error="Subject not found."), 404
            return jsonify(subject=rows[0])
        except (requests.RequestException, ValueError, IndexError):
            app.logger.exception("Could not update subject")
            return jsonify(error="The subject could not be updated."), 503

    @app.delete("/api/subjects/<uuid:subject_id>")
    @require_auth
    def delete_subject(subject_id):
        try:
            rows = supabase_write("DELETE", "subjects", query={"id": f"eq.{subject_id}"})
            if not rows:
                return jsonify(error="Subject not found."), 404
            return jsonify(deleted=True)
        except (requests.RequestException, ValueError):
            app.logger.exception("Could not delete subject")
            return jsonify(error="The subject could not be deleted."), 503

    @app.get("/api/subjects/<uuid:subject_id>/topics")
    @require_auth
    def list_topics(subject_id):
        try:
            topics = supabase_rows(
                "topics",
                {"select": "id,subject_id,name,status,position,completed_at,created_at,updated_at", "subject_id": f"eq.{subject_id}", "order": "position.asc,created_at.asc"},
            )
            return jsonify(topics=topics)
        except (requests.RequestException, ValueError):
            app.logger.exception("Could not list topics")
            return jsonify(error="Topics are temporarily unavailable."), 503

    @app.post("/api/subjects/<uuid:subject_id>/topics")
    @require_auth
    def create_topic(subject_id):
        payload, error = validate_topic_payload(request.get_json(silent=True), creating=True)
        if error:
            return jsonify(error=error), 400
        payload.update(user_id=g.user["id"], subject_id=str(subject_id))
        if payload["status"] == "completed":
            payload["completed_at"] = datetime.now(timezone.utc).isoformat()
        try:
            rows = supabase_write("POST", "topics", payload=payload)
            return jsonify(topic=rows[0]), 201
        except (requests.RequestException, ValueError, IndexError):
            app.logger.exception("Could not create topic")
            return jsonify(error="The topic could not be saved."), 503

    @app.patch("/api/topics/<uuid:topic_id>")
    @require_auth
    def update_topic(topic_id):
        payload, error = validate_topic_payload(request.get_json(silent=True))
        if error:
            return jsonify(error=error), 400
        if "status" in payload:
            payload["completed_at"] = datetime.now(timezone.utc).isoformat() if payload["status"] == "completed" else None
        payload["updated_at"] = datetime.now(timezone.utc).isoformat()
        try:
            rows = supabase_write("PATCH", "topics", query={"id": f"eq.{topic_id}"}, payload=payload)
            if not rows:
                return jsonify(error="Topic not found."), 404
            return jsonify(topic=rows[0])
        except (requests.RequestException, ValueError, IndexError):
            app.logger.exception("Could not update topic")
            return jsonify(error="The topic could not be updated."), 503

    @app.delete("/api/topics/<uuid:topic_id>")
    @require_auth
    def delete_topic(topic_id):
        try:
            rows = supabase_write("DELETE", "topics", query={"id": f"eq.{topic_id}"})
            if not rows:
                return jsonify(error="Topic not found."), 404
            return jsonify(deleted=True)
        except (requests.RequestException, ValueError):
            app.logger.exception("Could not delete topic")
            return jsonify(error="The topic could not be deleted."), 503

    @app.get("/api/profile")
    @require_auth
    def get_profile():
        try:
            rows = supabase_rows("profiles", {"select": "full_name,timezone", "id": f"eq.{g.user['id']}", "limit": "1"})
            if rows:
                return jsonify(profile=rows[0])
            return jsonify(profile={"full_name": (g.user.get("user_metadata") or {}).get("full_name", ""), "timezone": "Asia/Kolkata"})
        except (requests.RequestException, ValueError):
            app.logger.exception("Could not read profile")
            return jsonify(error="Profile settings are temporarily unavailable."), 503

    @app.patch("/api/profile")
    @require_auth
    def update_profile():
        data = request.get_json(silent=True)
        if not isinstance(data, dict) or set(data) - {"full_name", "timezone"} or not data:
            return jsonify(error="Send a profile name or timezone to update."), 400
        payload = {}
        if "full_name" in data:
            name = data["full_name"]
            if not isinstance(name, str) or len(name.strip()) > 100:
                return jsonify(error="Name must be text and 100 characters or fewer."), 400
            payload["full_name"] = name.strip()
        if "timezone" in data:
            tz = data["timezone"]
            if not isinstance(tz, str) or len(tz) > 80 or not re.fullmatch(r"[A-Za-z0-9_+-]+(?:/[A-Za-z0-9_+-]+)*", tz):
                return jsonify(error="Enter a valid timezone name."), 400
            payload["timezone"] = tz
        payload["updated_at"] = datetime.now(timezone.utc).isoformat()
        query = {"id": f"eq.{g.user['id']}"}
        try:
            rows = supabase_write("PATCH", "profiles", query=query, payload=payload)
            if not rows:
                rows = supabase_write("POST", "profiles", payload={"id": g.user["id"], **payload})
            return jsonify(profile={"full_name": rows[0]["full_name"], "timezone": rows[0]["timezone"]})
        except (requests.RequestException, ValueError, IndexError, KeyError):
            app.logger.exception("Could not update profile")
            return jsonify(error="Profile changes could not be saved."), 503

    @app.get("/api/study-sessions")
    @require_auth
    def list_study_sessions():
        try:
            sessions = supabase_rows(
                "study_sessions",
                {"select": "id,learning_path_id,started_at,ended_at,duration_minutes,notes", "order": "started_at.desc", "limit": "100"},
            )
            active = next((item for item in sessions if item.get("ended_at") is None), None)
            return jsonify(active_session=active, sessions=sessions)
        except (requests.RequestException, ValueError):
            app.logger.exception("Could not load study sessions")
            return jsonify(error="Study sessions are temporarily unavailable."), 503

    @app.post("/api/study-sessions")
    @require_auth
    def start_study_session():
        data = request.get_json(silent=True)
        if not isinstance(data, dict) or set(data) - {"learning_path_id"}:
            return jsonify(error="Choose a learning path or leave it blank."), 400
        path_id = data.get("learning_path_id")
        if path_id:
            try:
                path_id = str(UUID(path_id))
            except (TypeError, ValueError, AttributeError):
                return jsonify(error="Choose a valid learning path."), 400
        try:
            active = supabase_rows("study_sessions", {"select": "id", "ended_at": "is.null", "limit": "1"})
            if active:
                return jsonify(error="A study session is already running. Stop it before starting another."), 409
            payload = {"user_id": g.user["id"], "started_at": datetime.now(timezone.utc).isoformat()}
            if path_id:
                payload["learning_path_id"] = path_id
            rows = supabase_write("POST", "study_sessions", payload=payload)
            return jsonify(session=rows[0]), 201
        except (requests.RequestException, ValueError, IndexError):
            app.logger.exception("Could not start study session")
            return jsonify(error="The study session could not be started."), 503

    @app.patch("/api/study-sessions/<uuid:session_id>/stop")
    @require_auth
    def stop_study_session(session_id):
        try:
            rows = supabase_write(
                "PATCH",
                "study_sessions",
                query={"id": f"eq.{session_id}", "ended_at": "is.null"},
                payload={"ended_at": datetime.now(timezone.utc).isoformat()},
            )
            if not rows:
                return jsonify(error="Running study session not found."), 404
            return jsonify(session=rows[0])
        except (requests.RequestException, ValueError, IndexError):
            app.logger.exception("Could not stop study session")
            return jsonify(error="The study session could not be stopped."), 503

    @app.get("/api/journal")
    @require_auth
    def list_journal_entries():
        try:
            entries = supabase_rows(
                "journal_entries",
                {"select": "id,learning_path_id,subject_id,entry_date,title,what_learned,notes,created_at,updated_at", "order": "entry_date.desc,created_at.desc", "limit": "100"},
            )
            return jsonify(entries=entries)
        except (requests.RequestException, ValueError):
            app.logger.exception("Could not list journal entries")
            return jsonify(error="Journal entries are temporarily unavailable."), 503

    @app.post("/api/journal")
    @require_auth
    def create_journal_entry():
        payload, error = validate_journal_payload(request.get_json(silent=True), creating=True)
        if error:
            return jsonify(error=error), 400
        payload["user_id"] = g.user["id"]
        try:
            rows = supabase_write("POST", "journal_entries", payload=payload)
            return jsonify(entry=rows[0]), 201
        except (requests.RequestException, ValueError, IndexError):
            app.logger.exception("Could not create journal entry")
            return jsonify(error="The journal entry could not be saved."), 503

    @app.patch("/api/journal/<uuid:entry_id>")
    @require_auth
    def update_journal_entry(entry_id):
        payload, error = validate_journal_payload(request.get_json(silent=True))
        if error:
            return jsonify(error=error), 400
        payload["updated_at"] = datetime.now(timezone.utc).isoformat()
        try:
            rows = supabase_write("PATCH", "journal_entries", query={"id": f"eq.{entry_id}"}, payload=payload)
            if not rows:
                return jsonify(error="Journal entry not found."), 404
            return jsonify(entry=rows[0])
        except (requests.RequestException, ValueError, IndexError):
            app.logger.exception("Could not update journal entry")
            return jsonify(error="The journal entry could not be updated."), 503

    @app.delete("/api/journal/<uuid:entry_id>")
    @require_auth
    def delete_journal_entry(entry_id):
        try:
            rows = supabase_write("DELETE", "journal_entries", query={"id": f"eq.{entry_id}"})
            if not rows:
                return jsonify(error="Journal entry not found."), 404
            return jsonify(deleted=True)
        except (requests.RequestException, ValueError):
            app.logger.exception("Could not delete journal entry")
            return jsonify(error="The journal entry could not be deleted."), 503

    @app.get("/api/analytics")
    @require_auth
    def analytics_data():
        since = (datetime.now(timezone.utc) - timedelta(days=90)).isoformat()
        try:
            paths = supabase_rows("learning_paths", {"select": "id,name,status"})
            subjects = supabase_rows("subjects", {"select": "id,learning_path_id,name"})
            topics = supabase_rows("topics", {"select": "id,subject_id,name,status"})
            sessions = supabase_rows(
                "study_sessions",
                {"select": "id,learning_path_id,started_at,ended_at,duration_minutes", "started_at": f"gte.{since}", "order": "started_at.asc", "limit": "2000"},
            )
            return jsonify(paths=paths, subjects=subjects, topics=topics, sessions=sessions)
        except (requests.RequestException, ValueError):
            app.logger.exception("Could not load analytics")
            return jsonify(error="Analytics are temporarily unavailable."), 503

    return app
