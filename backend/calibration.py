"""File persistence for measured speech samples; insertion order is significant."""
from file_state import Snapshot


class Samples:
    def __init__(self, root):
        self.file = Snapshot(root, 'voiceover-stats', list)
        self.rows = self.file.read()[1]
        self.pending = []

    def ratios(self, voice):
        return [row[2] for row in reversed(self.rows) if row[0] == voice][:400]

    def add(self, voice, audio, ratio, metrics):
        if not any(row[:2] == [voice, audio] for row in self.rows):
            row = [voice, audio, ratio, metrics]
            self.rows.append(row)
            self.pending.append(row)

    def commit(self):
        if self.pending:
            def append(rows):
                seen = {tuple(row[:2]) for row in rows}
                rows.extend(row for row in self.pending if tuple(row[:2]) not in seen)
            self.file.update(append)
            self.pending.clear()

    def __enter__(self):
        return self

    def __exit__(self, kind, *_):
        if not kind:
            self.commit()

    def close(self):
        self.pending.clear()
