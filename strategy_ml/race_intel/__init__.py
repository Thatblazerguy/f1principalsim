"""Race intelligence: FastF1-trained models for AI race strategy.

collect.py   download historical race laps with FastF1 into a flat lap table
features.py  turn the lap table into training sets (degradation, pit, undercut, overtake, weather)
train.py     fit small, explainable models and export them for the game
serve.py     optional HTTP service: fresh models and pre-race briefs
"""

MODEL_VERSION = 1
