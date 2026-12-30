require 'json'

package = JSON.parse(File.read(File.join(__dir__, 'package.json')))

Pod::Spec.new do |s|
  s.name = 'AtollCapacitorWhisper'
  s.version = package['version']
  s.summary = package['description']
  s.license = 'MIT'
  s.homepage = 'https://atoll.chat'
  s.author = 'Atoll'
  s.source = { :path => '.' }
  s.source_files = 'ios/Sources/**/*.{swift,h,m,cc,mm,cpp}'
  s.exclude_files = 'ios/Sources/WhisperPlugin/include/**/*'
  s.preserve_paths = 'ios/TinyAsr.xcframework', 'ios/Sources/WhisperPlugin/include/**/*'
  s.pod_target_xcconfig = {
    'SWIFT_INCLUDE_PATHS' => '$(PODS_TARGET_SRCROOT)/ios/Sources/WhisperPlugin/include'
  }
  s.ios.deployment_target = '16.4'
  s.dependency 'Capacitor'
  s.swift_version = '5.1'
  s.vendored_frameworks = 'ios/TinyAsr.xcframework'
end
