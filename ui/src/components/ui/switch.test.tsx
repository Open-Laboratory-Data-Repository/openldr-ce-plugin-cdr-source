import { render, screen } from '@testing-library/react';
import { Switch } from './switch';

// Layer proven here: the classes the switch draws with. A class test cannot prove how it looks;
// the browser check in light and dark does. It does pin that no colour is hard-coded.
function parts(checked: boolean) {
  render(<Switch checked={checked} onCheckedChange={() => {}} data-testid="sw" />);
  const track = screen.getByTestId('sw');
  return { track: track.className, thumb: track.querySelector('span')!.className };
}

describe('the switch', () => {
  for (const checked of [false, true]) {
    it(`draws its ${checked ? 'on' : 'off'} state from theme tokens only`, () => {
      const { track, thumb } = parts(checked);
      for (const cls of [track, thumb]) {
        expect(cls).not.toMatch(/\b(bg|ring|border)-(white|black)\b|\/15|#[0-9a-f]{3,6}/i);
      }
      expect(thumb).toMatch(/\bbg-background\b/);
    });
  }

  it('draws the off track in the muted foreground, which reads on the page in both themes, not in the faint input colour', () => {
    const { track } = parts(false);
    expect(track).toMatch(/\bbg-muted-foreground\b/);
    expect(track).not.toMatch(/\bbg-input\b/);
  });

  it('draws the on track in the primary colour', () => {
    expect(parts(true).track).toMatch(/\bbg-primary\b/);
  });
});
