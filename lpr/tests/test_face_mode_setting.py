"""`LPR_FACE_MODE` is forgiving: a typo must not stop any LPR process (the gate one included)."""
import logging

import pytest

from lpr.settings import Settings


@pytest.mark.parametrize('raw, expected', [
    ('off', 'off'), ('bestshot', 'bestshot'), ('  BestShot ', 'bestshot'), ('OFF', 'off'), ('', 'off'),
])
def test_valid_values_are_normalised(raw, expected, caplog):
    with caplog.at_level(logging.WARNING):
        assert Settings(LPR_FACE_MODE=raw).LPR_FACE_MODE == expected
    assert not [r for r in caplog.records if 'LPR_FACE_MODE' in r.getMessage()]


@pytest.mark.parametrize('raw', ['bestshoot', 'identify', 'true', '1'])
def test_unknown_value_falls_back_to_off_with_a_warning(raw, caplog):
    with caplog.at_level(logging.WARNING):
        assert Settings(LPR_FACE_MODE=raw).LPR_FACE_MODE == 'off'
    assert any('LPR_FACE_MODE' in r.getMessage() and repr(raw) in r.getMessage() for r in caplog.records)


def test_env_typo_does_not_break_settings(monkeypatch):
    monkeypatch.setenv('LPR_FACE_MODE', 'bestshoot')
    assert Settings().LPR_FACE_MODE == 'off'
