#!/usr/bin/env python3
"""
Generate an original genuine 2D vector animation project (.sif) for Synfig CLI.

Creates a 3-second (72 frames @ 24 fps, 640x360) hand-authored vector scene:
- Clean dusk studio background
- Ground plane with subtle contact shadows
- Animated cloud layer drifting across the sky
- Original articulated 2D character rig (torso, head, blinking eyes, waving arm,
  breathing sway) animated with Synfig waypoints
- Bouncing vector ball following parabolic arcs

No static slideshows, no camera zoom tricks — genuine 2D vector animation
evaluated and rasterized frame-by-frame by Synfig Studio CLI.
"""

from pathlib import Path
import sys


def make_sif_xml() -> str:
    return """<?xml version="1.0" encoding="UTF-8"?>
<canvas version="1.0" width="640" height="360" xres="2834.645752" yres="2834.645752"
        view-box="-4.0 2.25 4.0 -2.25" antialias="1" fps="24.000000"
        begin-time="0f" end-time="71f" bgcolor="0.070000 0.086000 0.110000 1.000000">
  <name>Frameforge 2D Engine Test</name>
  <desc>Original 2D vector character and motion test rendered via Synfig CLI.</desc>

  <!-- Layer 1: Sky / Studio Backdrop -->
  <layer type="SolidColor" active="true" version="0.1" desc="Backdrop">
    <param name="z_depth"><real value="0.0"/></param>
    <param name="amount"><real value="1.0"/></param>
    <param name="blend_method"><integer value="0"/></param>
    <param name="color">
      <color><r>0.070</r><g>0.095</g><b>0.135</b><a>1.0</a></color>
    </param>
  </layer>

  <!-- Layer 2: Drifting Cloud -->
  <layer type="group" active="true" version="0.1" desc="DriftingCloud">
    <param name="z_depth"><real value="0.0"/></param>
    <param name="amount"><real value="0.88"/></param>
    <param name="blend_method"><integer value="0"/></param>
    <param name="transformation">
      <composite type="transformation">
        <offset>
          <animated type="vector">
            <waypoint time="0f" before="linear" after="linear">
              <vector><x>-3.1</x><y>1.25</y></vector>
            </waypoint>
            <waypoint time="71f" before="linear" after="linear">
              <vector><x>3.0</x><y>1.15</y></vector>
            </waypoint>
          </animated>
        </offset>
        <angle><angle value="0.0"/></angle>
        <skew_angle><angle value="0.0"/></skew_angle>
        <scale><vector><x>1.0</x><y>1.0</y></vector></scale>
      </composite>
    </param>
    <param name="canvas">
      <canvas>
        <layer type="circle" active="true" version="0.2" desc="CloudLeft">
          <param name="color"><color><r>0.82</r><g>0.87</g><b>0.94</b><a>1.0</a></color></param>
          <param name="radius"><real value="0.32"/></param>
          <param name="origin"><vector><x>-0.35</x><y>-0.06</y></vector></param>
        </layer>
        <layer type="circle" active="true" version="0.2" desc="CloudCenter">
          <param name="color"><color><r>0.86</r><g>0.90</g><b>0.96</b><a>1.0</a></color></param>
          <param name="radius"><real value="0.42"/></param>
          <param name="origin"><vector><x>0.0</x><y>0.05</y></vector></param>
        </layer>
        <layer type="circle" active="true" version="0.2" desc="CloudRight">
          <param name="color"><color><r>0.82</r><g>0.87</g><b>0.94</b><a>1.0</a></color></param>
          <param name="radius"><real value="0.28"/></param>
          <param name="origin"><vector><x>0.38</x><y>-0.08</y></vector></param>
        </layer>
      </canvas>
    </param>
  </layer>

  <!-- Layer 3: Ground Plane -->
  <layer type="rectangle" active="true" version="0.2" desc="Ground">
    <param name="color"><color><r>0.125</r><g>0.155</g><b>0.200</b><a>1.0</a></color></param>
    <param name="point1"><vector><x>-4.2</x><y>-1.15</y></vector></param>
    <param name="point2"><vector><x>4.2</x><y>-2.35</y></vector></param>
  </layer>

  <!-- Layer 4: Character Shadow -->
  <layer type="circle" active="true" version="0.2" desc="CharacterShadow">
    <param name="color"><color><r>0.04</r><g>0.05</g><b>0.07</b><a>0.55</a></color></param>
    <param name="radius"><real value="0.52"/></param>
    <param name="origin"><vector><x>-1.1</x><y>-1.22</y></vector></param>
  </layer>

  <!-- Layer 5: Articulated 2D Character Rig -->
  <layer type="group" active="true" version="0.1" desc="CharacterRig">
    <param name="z_depth"><real value="0.0"/></param>
    <param name="amount"><real value="1.0"/></param>
    <param name="blend_method"><integer value="0"/></param>
    <param name="transformation">
      <composite type="transformation">
        <offset>
          <animated type="vector">
            <waypoint time="0f" before="clamped" after="clamped">
              <vector><x>-1.10</x><y>-0.25</y></vector>
            </waypoint>
            <waypoint time="18f" before="clamped" after="clamped">
              <vector><x>-1.10</x><y>-0.18</y></vector>
            </waypoint>
            <waypoint time="36f" before="clamped" after="clamped">
              <vector><x>-1.10</x><y>-0.25</y></vector>
            </waypoint>
            <waypoint time="54f" before="clamped" after="clamped">
              <vector><x>-1.10</x><y>-0.18</y></vector>
            </waypoint>
            <waypoint time="71f" before="clamped" after="clamped">
              <vector><x>-1.10</x><y>-0.25</y></vector>
            </waypoint>
          </animated>
        </offset>
        <angle><angle value="0.0"/></angle>
        <skew_angle><angle value="0.0"/></skew_angle>
        <scale><vector><x>1.0</x><y>1.0</y></vector></scale>
      </composite>
    </param>
    <param name="canvas">
      <canvas>
        <!-- Legs -->
        <layer type="rectangle" active="true" version="0.2" desc="LeftLeg">
          <param name="color"><color><r>0.16</r><g>0.23</g><b>0.34</b><a>1.0</a></color></param>
          <param name="point1"><vector><x>-0.22</x><y>-0.35</y></vector></param>
          <param name="point2"><vector><x>-0.06</x><y>-0.98</y></vector></param>
        </layer>
        <layer type="rectangle" active="true" version="0.2" desc="RightLeg">
          <param name="color"><color><r>0.16</r><g>0.23</g><b>0.34</b><a>1.0</a></color></param>
          <param name="point1"><vector><x>0.06</x><y>-0.35</y></vector></param>
          <param name="point2"><vector><x>0.22</x><y>-0.98</y></vector></param>
        </layer>

        <!-- Torso -->
        <layer type="rectangle" active="true" version="0.2" desc="Torso">
          <param name="color"><color><r>0.23</r><g>0.51</g><b>0.96</b><a>1.0</a></color></param>
          <param name="point1"><vector><x>-0.34</x><y>0.36</y></vector></param>
          <param name="point2"><vector><x>0.34</x><y>-0.40</y></vector></param>
        </layer>

        <!-- Left Static Arm -->
        <layer type="rectangle" active="true" version="0.2" desc="LeftArm">
          <param name="color"><color><r>0.20</r><g>0.44</g><b>0.84</b><a>1.0</a></color></param>
          <param name="point1"><vector><x>-0.50</x><y>0.28</y></vector></param>
          <param name="point2"><vector><x>-0.36</x><y>-0.22</y></vector></param>
        </layer>

        <!-- Right Waving Arm (Rotated Rig Pivot) -->
        <layer type="group" active="true" version="0.1" desc="RightArmPivot">
          <param name="transformation">
            <composite type="transformation">
              <offset><vector><x>0.34</x><y>0.24</y></vector></offset>
              <angle>
                <animated type="angle">
                  <waypoint time="0f" before="clamped" after="clamped"><angle value="20.0"/></waypoint>
                  <waypoint time="12f" before="clamped" after="clamped"><angle value="110.0"/></waypoint>
                  <waypoint time="24f" before="clamped" after="clamped"><angle value="72.0"/></waypoint>
                  <waypoint time="36f" before="clamped" after="clamped"><angle value="118.0"/></waypoint>
                  <waypoint time="48f" before="clamped" after="clamped"><angle value="70.0"/></waypoint>
                  <waypoint time="60f" before="clamped" after="clamped"><angle value="112.0"/></waypoint>
                  <waypoint time="71f" before="clamped" after="clamped"><angle value="20.0"/></waypoint>
                </animated>
              </angle>
              <skew_angle><angle value="0.0"/></skew_angle>
              <scale><vector><x>1.0</x><y>1.0</y></vector></scale>
            </composite>
          </param>
          <param name="canvas">
            <canvas>
              <layer type="rectangle" active="true" version="0.2" desc="RightForearm">
                <param name="color"><color><r>0.28</r><g>0.58</g><b>0.98</b><a>1.0</a></color></param>
                <param name="point1"><vector><x>-0.06</x><y>0.06</y></vector></param>
                <param name="point2"><vector><x>0.58</x><y>-0.08</y></vector></param>
              </layer>
              <layer type="circle" active="true" version="0.2" desc="RightHand">
                <param name="color"><color><r>0.94</r><g>0.79</g><b>0.64</b><a>1.0</a></color></param>
                <param name="radius"><real value="0.11"/></param>
                <param name="origin"><vector><x>0.62</x><y>-0.01</y></vector></param>
              </layer>
            </canvas>
          </param>
        </layer>

        <!-- Head Group with Nod & Blinking Eyes -->
        <layer type="group" active="true" version="0.1" desc="HeadGroup">
          <param name="transformation">
            <composite type="transformation">
              <offset><vector><x>0.0</x><y>0.76</y></vector></offset>
              <angle>
                <animated type="angle">
                  <waypoint time="0f" before="clamped" after="clamped"><angle value="0.0"/></waypoint>
                  <waypoint time="18f" before="clamped" after="clamped"><angle value="6.0"/></waypoint>
                  <waypoint time="36f" before="clamped" after="clamped"><angle value="-4.0"/></waypoint>
                  <waypoint time="54f" before="clamped" after="clamped"><angle value="5.0"/></waypoint>
                  <waypoint time="71f" before="clamped" after="clamped"><angle value="0.0"/></waypoint>
                </animated>
              </angle>
              <skew_angle><angle value="0.0"/></skew_angle>
              <scale><vector><x>1.0</x><y>1.0</y></vector></scale>
            </composite>
          </param>
          <param name="canvas">
            <canvas>
              <layer type="circle" active="true" version="0.2" desc="Head">
                <param name="color"><color><r>0.94</r><g>0.79</g><b>0.64</b><a>1.0</a></color></param>
                <param name="radius"><real value="0.34"/></param>
                <param name="origin"><vector><x>0.0</x><y>0.0</y></vector></param>
              </layer>
              <!-- Hair Cap -->
              <layer type="circle" active="true" version="0.2" desc="Hair">
                <param name="color"><color><r>0.11</r><g>0.13</g><b>0.18</b><a>1.0</a></color></param>
                <param name="radius"><real value="0.30"/></param>
                <param name="origin"><vector><x>-0.03</x><y>0.16</y></vector></param>
              </layer>
              <!-- Blinking Eyes -->
              <layer type="group" active="true" version="0.1" desc="Eyes">
                <param name="transformation">
                  <composite type="transformation">
                    <offset><vector><x>0.0</x><y>0.02</y></vector></offset>
                    <angle><angle value="0.0"/></angle>
                    <skew_angle><angle value="0.0"/></skew_angle>
                    <scale>
                      <animated type="vector">
                        <waypoint time="0f" before="clamped" after="clamped"><vector><x>1.0</x><y>1.0</y></vector></waypoint>
                        <waypoint time="28f" before="clamped" after="clamped"><vector><x>1.0</x><y>1.0</y></vector></waypoint>
                        <waypoint time="31f" before="clamped" after="clamped"><vector><x>1.0</x><y>0.12</y></vector></waypoint>
                        <waypoint time="34f" before="clamped" after="clamped"><vector><x>1.0</x><y>1.0</y></vector></waypoint>
                        <waypoint time="71f" before="clamped" after="clamped"><vector><x>1.0</x><y>1.0</y></vector></waypoint>
                      </animated>
                    </scale>
                  </composite>
                </param>
                <param name="canvas">
                  <canvas>
                    <layer type="circle" active="true" version="0.2" desc="LeftEye">
                      <param name="color"><color><r>0.08</r><g>0.10</g><b>0.13</b><a>1.0</a></color></param>
                      <param name="radius"><real value="0.045"/></param>
                      <param name="origin"><vector><x>-0.11</x><y>0.0</y></vector></param>
                    </layer>
                    <layer type="circle" active="true" version="0.2" desc="RightEye">
                      <param name="color"><color><r>0.08</r><g>0.10</g><b>0.13</b><a>1.0</a></color></param>
                      <param name="radius"><real value="0.045"/></param>
                      <param name="origin"><vector><x>0.11</x><y>0.0</y></vector></param>
                    </layer>
                  </canvas>
                </param>
              </layer>
              <!-- Mouth -->
              <layer type="rectangle" active="true" version="0.2" desc="Mouth">
                <param name="color"><color><r>0.58</r><g>0.26</g><b>0.24</b><a>1.0</a></color></param>
                <param name="point1"><vector><x>-0.08</x><y>-0.13</y></vector></param>
                <param name="point2"><vector><x>0.08</x><y>-0.16</y></vector></param>
              </layer>
            </canvas>
          </param>
        </layer>
      </canvas>
    </param>
  </layer>

  <!-- Layer 6: Bouncing Ball with Squash & Stretch -->
  <layer type="group" active="true" version="0.1" desc="BouncingBall">
    <param name="transformation">
      <composite type="transformation">
        <offset>
          <animated type="vector">
            <waypoint time="0f" before="clamped" after="clamped"><vector><x>1.35</x><y>0.85</y></vector></waypoint>
            <waypoint time="18f" before="clamped" after="clamped"><vector><x>1.35</x><y>-0.92</y></vector></waypoint>
            <waypoint time="36f" before="clamped" after="clamped"><vector><x>1.35</x><y>0.65</y></vector></waypoint>
            <waypoint time="54f" before="clamped" after="clamped"><vector><x>1.35</x><y>-0.92</y></vector></waypoint>
            <waypoint time="71f" before="clamped" after="clamped"><vector><x>1.35</x><y>0.85</y></vector></waypoint>
          </animated>
        </offset>
        <angle><angle value="0.0"/></angle>
        <skew_angle><angle value="0.0"/></skew_angle>
        <scale>
          <animated type="vector">
            <waypoint time="0f" before="clamped" after="clamped"><vector><x>1.0</x><y>1.0</y></vector></waypoint>
            <waypoint time="16f" before="clamped" after="clamped"><vector><x>0.92</x><y>1.10</y></vector></waypoint>
            <waypoint time="18f" before="clamped" after="clamped"><vector><x>1.22</x><y>0.78</y></vector></waypoint>
            <waypoint time="21f" before="clamped" after="clamped"><vector><x>0.96</x><y>1.06</y></vector></waypoint>
            <waypoint time="36f" before="clamped" after="clamped"><vector><x>1.0</x><y>1.0</y></vector></waypoint>
            <waypoint time="52f" before="clamped" after="clamped"><vector><x>0.92</x><y>1.10</y></vector></waypoint>
            <waypoint time="54f" before="clamped" after="clamped"><vector><x>1.22</x><y>0.78</y></vector></waypoint>
            <waypoint time="57f" before="clamped" after="clamped"><vector><x>0.96</x><y>1.06</y></vector></waypoint>
            <waypoint time="71f" before="clamped" after="clamped"><vector><x>1.0</x><y>1.0</y></vector></waypoint>
          </animated>
        </scale>
      </composite>
    </param>
    <param name="canvas">
      <canvas>
        <layer type="circle" active="true" version="0.2" desc="BallBody">
          <param name="color"><color><r>0.92</r><g>0.62</g><b>0.18</b><a>1.0</a></color></param>
          <param name="radius"><real value="0.28"/></param>
          <param name="origin"><vector><x>0.0</x><y>0.0</y></vector></param>
        </layer>
      </canvas>
    </param>
  </layer>
</canvas>
"""


def main() -> int:
    output_path = Path(sys.argv[1]) if len(sys.argv) > 1 else Path("out/test-scene.sif")
    output_path.parent.mkdir(parents=True, exist_ok=True)
    output_path.write_text(make_sif_xml(), encoding="utf-8")
    print(f"Created Synfig project: {output_path} ({output_path.stat().st_size} bytes)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
