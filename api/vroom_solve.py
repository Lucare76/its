"""Motore VROOM per l'Assegnazione Intelligente (funzione Python su Vercel).

Riceve un problema gia' pronto (matrice dei tempi, mezzi, servizi come
ritiro + consegna) dalla route Node /api/ops/vroom-plan e restituisce i giri.
Non legge ne' scrive il database: fa solo il calcolo.

Accesso: header x-vroom-key = sha256("vroom:" + SUPABASE_SERVICE_ROLE_KEY),
che solo il server dell'app sa calcolare.
"""
import hashlib
import hmac
import json
import os
from http.server import BaseHTTPRequestHandler

MAX_BODY_BYTES = 5_000_000


def expected_key():
    secret = os.environ.get("SUPABASE_SERVICE_ROLE_KEY", "")
    return hashlib.sha256(("vroom:" + secret).encode()).hexdigest() if secret else ""


def solve(problem):
    import vroom  # import qui: la funzione risponde subito anche agli errori di input

    data = vroom.Input()
    data.set_durations_matrix(profile="car", matrix_input=problem["matrix"])
    if problem.get("costs"):
        data.set_costs_matrix(profile="car", matrix_input=problem["costs"])
    for v in problem["vehicles"]:
        extra = {"max_tasks": int(v["max_tasks"])} if v.get("max_tasks") else {}
        data.add_vehicle(vroom.Vehicle(
            int(v["id"]), start=int(v["start"]), capacity=[int(v["capacity"])],
            skills={int(x) for x in v.get("skills", [])},
            time_window=vroom.TimeWindow(int(v["tw"][0]), int(v["tw"][1])),
            costs=vroom.VehicleCosts(fixed=int(v.get("fixed", 0)), per_hour=int(v.get("per_hour", 3600))),
            **extra,
        ))
    for s in problem["shipments"]:
        steps = []
        for key in ("pickup", "delivery"):
            st = s[key]
            steps.append(vroom.ShipmentStep(
                int(s["id"]), location=int(st["loc"]),
                default_setup=int(st.get("setup", 0)), default_service=int(st.get("service", 0)),
                time_windows=[vroom.TimeWindow(int(st["tw"][0]), int(st["tw"][1]))],
            ))
        data.add_shipment(steps[0], steps[1], amount=vroom.Amount([int(s["amount"])]),
                          skills={int(x) for x in s.get("skills", [])}, priority=int(s.get("priority", 0)))

    solution = data.solve(exploration_level=int(problem.get("exploration_level", 5)), nb_threads=int(problem.get("threads", 2)))
    routes = {}
    assigned = set()
    for _, row in solution.routes.iterrows():
        if row["type"] not in ("pickup", "delivery"):
            continue
        vid, sid = int(row["vehicle_id"]), int(row["id"])
        routes.setdefault(vid, []).append({"type": row["type"], "id": sid, "arrival": int(row["arrival"])})
        assigned.add(sid)
    unassigned = [int(s["id"]) for s in problem["shipments"] if int(s["id"]) not in assigned]
    return {"routes": [{"vehicle_id": vid, "steps": steps} for vid, steps in routes.items()], "unassigned": unassigned}


class handler(BaseHTTPRequestHandler):
    def _send(self, status, payload):
        body = json.dumps(payload).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        # Controllo di salute: dice solo se la libreria si carica.
        try:
            import vroom  # noqa: F401
            self._send(200, {"ok": True, "engine": "vroom"})
        except Exception as error:  # pragma: no cover
            self._send(500, {"ok": False, "error": str(error)})

    def do_POST(self):
        key = expected_key()
        if not key or not hmac.compare_digest(self.headers.get("x-vroom-key", ""), key):
            return self._send(401, {"error": "Non autorizzato."})
        length = int(self.headers.get("Content-Length") or 0)
        if length <= 0 or length > MAX_BODY_BYTES:
            return self._send(400, {"error": "Richiesta vuota o troppo grande."})
        try:
            problem = json.loads(self.rfile.read(length))
            return self._send(200, solve(problem))
        except Exception as error:
            return self._send(500, {"error": f"VROOM: {error}"})
