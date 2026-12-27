import { assertSha256 } from './canonical.mjs';
import {
  PINNED_BROWSER_BUNDLE_ROOT,
  PINNED_BROWSER_BUNDLE_SHA256,
  PINNED_BROWSER_EXECUTABLE,
  PINNED_BROWSER_SHA256
} from './isolation.mjs';

export function validateExternalInputBindings(bindings, expected, observed) {
  const expectedCandidate = assertSha256(expected.candidate_package_sha256, 'expected candidate package SHA-256');
  const expectedDriver = assertSha256(expected.setup_driver_sha256, 'expected setup-driver SHA-256');
  const expectedBrowserBundle = assertSha256(expected.browser_bundle_sha256, 'expected browser bundle SHA-256');
  for (const [name, value] of Object.entries({
    candidate_package_sha256: bindings.candidate_package_sha256,
    candidate_extension_tree_sha256: bindings.candidate_extension_tree_sha256,
    setup_driver_sha256: bindings.setup_driver_sha256,
    setup_driver_staged_tree_sha256: bindings.setup_driver_staged_tree_sha256,
    browser_executable_sha256: bindings.browser_executable_sha256,
    browser_bundle_sha256: bindings.browser_bundle_sha256,
    observed_candidate_package_sha256: observed.candidate_package_sha256,
    observed_candidate_extension_tree_sha256: observed.candidate_extension_tree_sha256,
    observed_setup_driver_sha256: observed.setup_driver_sha256,
    observed_browser_executable_sha256: observed.browser_executable_sha256,
    observed_browser_bundle_sha256: observed.browser_bundle_sha256
  })) assertSha256(value, name);
  if (bindings.candidate_package_sha256 !== expectedCandidate || observed.candidate_package_sha256 !== expectedCandidate) throw new Error('candidate ZIP does not match the independently supplied expected SHA-256');
  if (observed.candidate_extension_tree_sha256 !== bindings.candidate_extension_tree_sha256) throw new Error('externally extracted candidate tree does not match the observation');
  if (bindings.setup_driver_sha256 !== expectedDriver || bindings.setup_driver_staged_tree_sha256 !== expectedDriver || observed.setup_driver_sha256 !== expectedDriver) throw new Error('setup-driver does not match the independently supplied expected SHA-256');
  if (bindings.browser_executable_path !== PINNED_BROWSER_EXECUTABLE || observed.browser_executable_path !== PINNED_BROWSER_EXECUTABLE || bindings.browser_executable_sha256 !== PINNED_BROWSER_SHA256 || observed.browser_executable_sha256 !== PINNED_BROWSER_SHA256) throw new Error('browser executable does not match the sealed path/hash pin');
  if (expectedBrowserBundle !== PINNED_BROWSER_BUNDLE_SHA256 || bindings.browser_bundle_root !== PINNED_BROWSER_BUNDLE_ROOT || observed.browser_bundle_root !== PINNED_BROWSER_BUNDLE_ROOT || bindings.browser_bundle_sha256 !== PINNED_BROWSER_BUNDLE_SHA256 || observed.browser_bundle_sha256 !== PINNED_BROWSER_BUNDLE_SHA256) throw new Error('browser bundle does not match the independently supplied sealed root/tree-hash pin');
  return {
    candidate_package_sha256: expectedCandidate,
    candidate_extension_tree_sha256: observed.candidate_extension_tree_sha256,
    setup_driver_sha256: expectedDriver,
    browser_executable_path: PINNED_BROWSER_EXECUTABLE,
    browser_executable_sha256: PINNED_BROWSER_SHA256,
    browser_bundle_root: PINNED_BROWSER_BUNDLE_ROOT,
    browser_bundle_sha256: PINNED_BROWSER_BUNDLE_SHA256
  };
}
